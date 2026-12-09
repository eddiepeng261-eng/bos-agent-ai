import { createHash, randomUUID } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { AttachmentStore, type PromptPresentation } from "./attachment-store.js";
import { imageMimeType } from "../shared/image-type.js";
import {
  FileRecognitionService,
  type OmpImageInput,
} from "./file-recognition.js";
import { mentionContext } from "./mention-context.js";
import {
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS,
  dropItemsResultSchema,
  fileAttachmentSchema,
  attachmentPathSchema,
  ompAttachmentSessionRequestSchema,
  type AttachmentPath,
  type AttachmentPreview,
  type ComposerItem,
  type DropItemsResult,
  type FileAttachment,
} from "../shared/attachments.js";
import type { FolderReferenceStore } from "./folder-references.js";

import { ChatAttachmentOwners } from "./chat-attachment-owners.js";
import type { ChatAttachmentOwner } from "../shared/chat.js";
import { UserFacingError } from "../shared/user-error.js";

export class OmpAttachmentService {
  readonly owners = new ChatAttachmentOwners();
  constructor(
    private readonly store: AttachmentStore,
    private readonly chooseFiles: () => Promise<string[]>,
    private readonly recognition = new FileRecognitionService(),
    private readonly folders?: FolderReferenceStore,
  ) {}

  async recognizeSdkHistory(files: AttachmentPath[]): Promise<{message: string; images: OmpImageInput[]}> {
    const recognized = await this.recognition.recognize(files);
    return {
      message: recognized?.content.filter(item => item.type === "text").map(item => item.text).join("\n") ?? "",
      images: recognized?.content.filter((item): item is OmpImageInput => item.type === "image") ?? [],
    };
  }

  async select(sessionId: string): Promise<FileAttachment[]> {
    ompAttachmentSessionRequestSchema.parse({ sessionId });
    const selectedPaths = await this.chooseFiles();
    if (selectedPaths.length > MAX_ATTACHMENTS) {
      throw attachmentLimitError("attachment_too_many");
    }
    const seen = new Set<string>();
    const staged: AttachmentPath[] = [];
    try {
      for (const selectedPath of selectedPaths) {
        const path = await realpath(selectedPath);
        const info = await stat(path);
        if (!info.isFile()) throw new Error("只能选择普通文件。");
        if (info.size < 1) throw new Error("空文件不能作为附件。");
        if (info.size > MAX_ATTACHMENT_BYTES)
          throw attachmentLimitError("attachment_too_large");
        if (seen.has(path)) throw new Error("不能重复选择同一个文件。");
        seen.add(path);
        const attachment = fileAttachmentSchema.parse({
          id: randomUUID(),
          name: path.split(/[\\/]/).at(-1) || "attachment",
          size: info.size,
        });
        const stagedAttachment = await this.store.stageFile({
          ...attachment,
          path,
        });
        staged.push(stagedAttachment);
        await this.store.persist(sessionId, stagedAttachment);
      }
      return staged.map(({ id, name, size }) => ({ id, name, size }));
    } catch (error) {
      await Promise.all(
        staged.flatMap((attachment) => [
          this.store.discardStaged(attachment.path, attachment.id),
          this.store.discardSessionCopy(sessionId, attachment.id),
        ]),
      );
      throw error;
    }
  }

  /** Original composer can select files while it is still a draft with no session id. */
  async selectPending(
    limit = MAX_ATTACHMENTS,
    owner?: ChatAttachmentOwner,
  ): Promise<FileAttachment[]> {
    return this.stagePaths(await this.chooseFiles(), limit, owner);
  }

  async stagePaths(
    selectedPaths: string[],
    limit = MAX_ATTACHMENTS,
    owner?: ChatAttachmentOwner,
  ): Promise<FileAttachment[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_ATTACHMENTS)
      throw new Error("附件数量限制无效。");
    if (!Array.isArray(selectedPaths) || selectedPaths.length > limit)
      throw attachmentLimitError("attachment_too_many");
    const seen = new Set<string>();
    const staged: AttachmentPath[] = [];
    try {
      for (const selectedPath of selectedPaths) {
        if (
          typeof selectedPath !== "string" ||
          selectedPath.length < 1 ||
          selectedPath.length > 4096
        )
          throw new Error("文件路径无效。");
        const path = await realpath(selectedPath);
        const info = await stat(path);
        // Folders reach the composer through stageMixed, never this file-only path.
        if (info.isDirectory()) throw new Error("只能选择普通文件。");
        if (info.size < 1) throw new Error("空文件不能作为附件。");
        if (info.size > MAX_ATTACHMENT_BYTES)
          throw attachmentLimitError("attachment_too_large");
        if (seen.has(path)) throw new Error("不能重复选择同一个文件。");
        seen.add(path);
        const attachment = fileAttachmentSchema.parse({
          id: randomUUID(),
          name: path.split(/[\\/]/).at(-1) || "attachment",
          size: info.size,
        });
        staged.push(await this.store.stageFile({ ...attachment, path }));
      }
      if (owner)
        this.owners.register(
          staged.map((item) => item.id),
          owner,
        );
      return staged.map(({ id, name, size }) => ({ id, name, size }));
    } catch (error) {
      await Promise.all(
        staged.map((item) => this.store.discardStaged(item.path, item.id)),
      );
      throw error;
    }
  }

  /**
   * Mixed drop admission for files and local folders. Main classifies every
   * path from its real type; the renderer never decides from names or MIME.
   * Folders are staged first so a rejected file batch rolls them back, and the
   * result keeps the user's drop order.
   */
  async stageMixed(
    selectedPaths: string[],
    limit = MAX_ATTACHMENTS,
    owner?: ChatAttachmentOwner,
    existingFolderIds: string[] = [],
  ): Promise<DropItemsResult> {
    if (!this.folders) throw new Error("文件夹引用暂不可用。");
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_ATTACHMENTS)
      throw new Error("附件数量限制无效。");
    if (
      !Array.isArray(selectedPaths) ||
      selectedPaths.length < 1 ||
      selectedPaths.length > limit
    )
      throw attachmentLimitError("attachment_too_many");
    const folders: string[] = [],
      files: string[] = [],
      order: ("file" | "folder")[] = [],
      seen = new Set<string>();
    for (const selectedPath of selectedPaths) {
      if (
        typeof selectedPath !== "string" ||
        selectedPath.length < 1 ||
        selectedPath.length > 4096
      )
        throw new Error("文件路径无效。");
      const path = await realpath(selectedPath);
      if (seen.has(path)) throw new Error("同一个条目不能重复添加。");
      seen.add(path);
      const info = await stat(path);
      if (info.isDirectory()) {
        if (owner?.kind === "chat-draft" || owner?.kind === "chat-session")
          throw new Error("普通聊天暂不支持文件夹，请在 Work 中使用。");
        folders.push(path);
        order.push("folder");
      } else if (info.isFile()) {
        files.push(path);
        order.push("file");
      } else throw new Error("不支持的文件类型。");
    }
    const stagedFolders = folders.length
      ? await this.folders.stage(folders, existingFolderIds, limit)
      : [];
    let stagedFiles: FileAttachment[];
    try {
      stagedFiles = files.length
        ? await this.stagePaths(files, limit, owner)
        : [];
    } catch (error) {
      await this.folders.discard(stagedFolders.map((item) => item.id));
      throw error;
    }
    const folderQueue = [...stagedFolders],
      fileQueue = [...stagedFiles];
    const items: ComposerItem[] = order.map((kind) =>
      kind === "folder" ? folderQueue.shift()! : fileQueue.shift()!,
    );
    return dropItemsResultSchema.parse({ ok: true, items });
  }

  /** Main-only registered originals; Renderer never receives private paths. */
  async sdkMaterials(sessionId: string, ids: string[]): Promise<AttachmentPath[]> {
    if (ids.length > MAX_ATTACHMENTS) throw new Error("invalid_resource_list");
    return Promise.all(ids.map(async id => {
      const item = await this.store.resolveSessionCopy(sessionId, id);
      if (!item) throw new Error("resource_not_prepared");
      return item;
    }));
  }

  /** Main-only import after SDK download and command authorization. Not exposed by IPC. */
  async importSdkResources(sessionId: string, sources: AttachmentPath[]): Promise<string[]> {
    ompAttachmentSessionRequestSchema.parse({sessionId});
    if (!sources.length || sources.length > MAX_ATTACHMENTS || new Set(sources.map(item => item.id)).size !== sources.length)
      throw new Error("invalid_resource_list");
    for (const source of sources) {
      attachmentPathSchema.parse(source);
      const path = await realpath(source.path), info = await stat(path);
      if (!info.isFile() || info.size !== source.size || info.size < 1 || info.size > MAX_ATTACHMENT_BYTES)
        throw new Error("resource_size_mismatch");
      await this.store.persistImported(sessionId, {...source, path});
    }
    return sources.map(item => item.id);
  }

  async pastePending(
    rawItems: unknown[],
    limit = MAX_ATTACHMENTS,
    owner?: ChatAttachmentOwner,
  ): Promise<FileAttachment[]> {
    if (
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > MAX_ATTACHMENTS ||
      !Array.isArray(rawItems)
    )
      throw new Error("粘贴附件数量无效。");
    if (rawItems.length > limit) throw attachmentLimitError("attachment_too_many");
    const extensions: Record<string, string> = {
      "image/png": ".png",
      "image/jpeg": ".jpg",
      "image/gif": ".gif",
      "image/webp": ".webp",
    };
    const seen = new Set<string>();
    const staged: AttachmentPath[] = [];
    try {
      for (const [index, raw] of rawItems.entries()) {
        if (!raw || typeof raw !== "object" || Array.isArray(raw))
          throw new Error("粘贴内容无效。");
        const item = raw as { name?: unknown; bytes?: unknown; path?: unknown };
        if (typeof item.path === "string" && item.path) {
          const path = await realpath(item.path);
          if (seen.has(path)) throw new Error("不能重复选择同一个文件。");
          seen.add(path);
          const [file] = await this.stagePaths([path], 1);
          staged.push({...file, path});
          continue;
        }
        const bytes =
          item.bytes instanceof ArrayBuffer
            ? Buffer.from(item.bytes)
            : ArrayBuffer.isView(item.bytes)
              ? Buffer.from(
                  item.bytes.buffer,
                  item.bytes.byteOffset,
                  item.bytes.byteLength,
                )
              : null;
        if (!bytes || bytes.length < 1) throw new Error("粘贴图片为空。");
        if (bytes.length > MAX_ATTACHMENT_BYTES) throw attachmentLimitError("attachment_too_large");
        const mime = imageMimeType(bytes);
        if (!mime) throw new Error("仅支持粘贴图片。");
        const digest = createHash("sha256").update(bytes).digest("hex");
        if (seen.has(digest)) throw new Error("不能重复粘贴同一张图片。");
        seen.add(digest);
        const cleanName =
          typeof item.name === "string"
            ? item.name
                .replace(/[\\/]+/g, " ")
                .replace(/[\u0000-\u001f\u007f]/g, "")
                .trim()
                .slice(0, 200)
            : "";
        const base = cleanName || `粘贴图片 ${index + 1}`;
        const name = /\.[a-z0-9]{1,8}$/i.test(base)
          ? base
          : `${base}${extensions[mime]}`;
        const attachment = fileAttachmentSchema.parse({
          id: randomUUID(),
          name,
          size: bytes.length,
        });
        staged.push(
          await this.store.stageBytes(attachment, bytes, extensions[mime]!),
        );
      }
      if (owner)
        this.owners.register(
          staged.map((item) => item.id),
          owner,
        );
      return staged.map(({ id, name, size }) => ({ id, name, size }));
    } catch (error) {
      await Promise.all(
        staged.map((item) => this.store.discardStaged(item.path, item.id)),
      );
      throw error;
    }
  }

  /** Called by the prompt bridge only after a real session exists. */
  async attachPending(
    sessionId: string,
    ids: string[],
    chat = false,
  ): Promise<AttachmentPath[]> {
    ompAttachmentSessionRequestSchema.parse({ sessionId });
    if (
      !Array.isArray(ids) ||
      ids.length > MAX_ATTACHMENTS ||
      new Set(ids).size !== ids.length
    )
      throw new Error("附件列表无效。");
    if (!chat && ids.some((id) => this.owners.has(id)))
      throw new Error("聊天附件不能用于 Work。");
    if (chat) {
      for (const id of ids) {
        if (this.owners.has(id))
          this.owners.assertOwned([id], { kind: "chat-session", sessionId });
        else if (!(await this.store.resolveSessionCopy(sessionId, id)))
          throw new Error("附件不属于当前聊天。");
      }
    }
    const staged = new Map(
      (await this.store.loadStaged()).map((item) => [item.id, item]),
    );
    const attachments = await Promise.all(
      ids.map(async (id) => {
        const item =
          staged.get(id) ??
          (await this.store.resolveSessionCopy(sessionId, id));
        if (!item) throw new Error("待发送附件不存在或已过期。");
        return item;
      }),
    );
    const bound: AttachmentPath[] = [];
    const previouslyBound = new Set<string>();
    for (const item of attachments)
      if (await this.store.resolveSessionCopy(sessionId, item.id))
        previouslyBound.add(item.id);
    try {
      for (const item of attachments)
        bound.push(await this.store.persist(sessionId, item));
      return bound;
    } catch (error) {
      await Promise.all(
        bound
          .filter((item) => !previouslyBound.has(item.id))
          .map((item) => this.store.discardSessionCopy(sessionId, item.id)),
      );
      throw error;
    }
  }

  /** A draft token is consumed only after OMP accepted the prompt/queue input. */
  async completePrompt(sessionId: string, ids: string[]): Promise<void> {
    ompAttachmentSessionRequestSchema.parse({ sessionId });
    const staged = new Map(
      (await this.store.loadStaged()).map((item) => [item.id, item]),
    );
    for (const id of ids) {
      if (!(await this.store.resolveSessionCopy(sessionId, id)))
        throw new Error("会话附件不存在。");
      const item = staged.get(id);
      if (item) await this.store.discardStaged(item.path, item.id);
    }
  }

  async describeQueued(sessionId: string, ids: string[]): Promise<FileAttachment[]> {
    const staged = new Map((await this.store.loadStaged()).map(item => [item.id, item]));
    const attachments = await Promise.all(ids.map(async (id) => {
      if (this.owners.has(id))
        throw new Error("聊天附件不能用于 Work。");
      return (await this.store.resolveSessionCopy(sessionId, id)) ?? staged.get(id) ?? null;
    }));
    if (attachments.some(item => !item))
      throw new Error("排队消息的附件已失效，请重新添加。");
    return attachments.map(item => ({ id: item!.id, name: item!.name, size: item!.size }));
  }

  async resolveForReveal(sessionId: string, attachment: FileAttachment): Promise<string> {
    const stored = await this.store.resolveSessionCopy(sessionId, attachment.id);
    if (!stored || stored.name !== attachment.name || stored.size !== attachment.size)
      throw new Error("会话附件不存在或已失效。");
    const info = await stat(stored.path).catch(() => null);
    if (!info?.isFile())
      throw new Error("会话附件不存在或已失效。");
    return stored.path;
  }

  preview(
    sessionId: string,
    attachment: FileAttachment,
  ): Promise<AttachmentPreview> {
    return this.store.preview({ sessionId, attachment });
  }

  previewStaged(
    attachment: FileAttachment,
    sessionId?: string,
  ): Promise<AttachmentPreview> {
    return this.store.previewStaged(attachment, sessionId);
  }

  bindChatAttachments(draftId: string, sessionId: string, ids: string[]): void {
    this.owners.bindDraft(draftId, sessionId, ids);
  }
  async rollbackChatAttachments(sessionId: string): Promise<void> {
    const ids = this.owners.rollbackSession(sessionId);
    await Promise.all(
      ids.map((id) => this.store.discardSessionCopy(sessionId, id)),
    );
  }
  async prepareChatPrompt(
    sessionId: string,
    text: string,
    ids: string[],
    referenceContext = "",
    presentation?: PromptPresentation,
  ): Promise<{
    message: string;
    images: OmpImageInput[];
    attachments: FileAttachment[];
  }> {
    return this.preparePrompt(sessionId, text, ids, "", [], true, [], referenceContext, presentation);
  }
  async preparePrompt(
    sessionId: string,
    text: string,
    ids: string[],
    cwd: string,
    mentions: string[],
    chat = false,
    folders: { name: string; path: string }[] = [],
    referenceContext = "",
    presentation?: PromptPresentation,
  ): Promise<{
    message: string;
    images: OmpImageInput[];
    attachments: FileAttachment[];
  }> {
    const bound = await this.attachPending(sessionId, ids, chat);
    const recognized = await this.recognition.recognize(bound, {
      includeLocalPaths: !chat,
    });
    const mention = chat ? undefined : await mentionContext(cwd, mentions);
    const content = recognized?.content
      .filter((item) => item.type === "text")
      .map((item) => item.text)
      .join("\n\n");
    // The authorized path stays inside this local execution chain; the model is
    // told the contents are unread so it reads only what the task needs.
    const folderContext = folders.length
      ? [
          "<bosagent_folders>",
          ...folders.map(
            ({ name, path }) =>
              `- ${name}: ${path}\n  本机目录，内容尚未读取，请按任务需要读取。`,
          ),
          "</bosagent_folders>",
        ].join("\n")
      : "";
    const context = [
      content,
      recognized?.summary,
      mention?.content,
      mention?.summary,
      folderContext,
      referenceContext,
    ]
      .filter(Boolean)
      .join("\n\n");
    const message = context || presentation
      ? `${text}\n\n<bosagent_input id="${randomUUID()}">\n${context}\n</bosagent_input>`
      : text;
    if (Buffer.byteLength(message, "utf8") > 900_000)
      throw new UserFacingError({
        kind: "failed",
        outcome: "not_started",
        reason: "消息和附件内容超过单次发送上限，请减少附件或拆分发送。",
      });
    if (context || presentation)
      await this.store.savePromptMetadata(
        sessionId,
        message,
        text,
        bound.map(({ id, name, size }) => ({ id, name, size })),
        presentation,
      );
    return {
      message,
      images: (recognized?.content.filter((item) => item.type === "image") ??
        []) as OmpImageInput[],
      attachments: bound.map(({ id, name, size }) => ({ id, name, size })),
    };
  }
}


function attachmentLimitError(code: "attachment_too_many" | "attachment_too_large") {
  return new UserFacingError({kind: "failed", outcome: "not_started", code,
    reason: code === "attachment_too_many" ? `最多添加 ${MAX_ATTACHMENTS} 个附件。` : "单个附件不能超过 200 MB。"});
}
