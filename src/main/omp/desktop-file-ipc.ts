import { z } from "zod";
import { randomUUID } from "node:crypto";
import { folderTrustCommandSchema, folderTrustResultSchema } from "../../shared/folder-trust";
import { writeFile } from "node:fs/promises";
import { IPC_CHANNELS } from "../../shared/channels.js";
import {
  chatAttachmentOwnerSchema,
  type ChatAttachmentOwner,
} from "../../shared/chat.js";
import {
  MAX_ATTACHMENTS,
  attachmentPreviewRequestSchema,
  pendingAttachmentPreviewRequestSchema,
  attachmentPreviewSchema,
  dropItemsResultSchema,
  pasteAttachmentsResultSchema,
} from "../../shared/attachments.js";
import {
  projectFilePreviewSchema,
  suggestFilesResultSchema,
} from "../../shared/review.js";
import {
  generatedImageFileExtension,
  generatedImagePreviewRequestSchema,
  generatedImagePreviewSchema,
  generatedImageSaveResultSchema,
} from "../../shared/generated-image.js";
import {
  workspaceFileCommandSchema,
  workspaceFileResultSchema,
} from "../../shared/workspace-files.js";
import { registerDesktopHtmlPreviewIpc } from "./desktop-html-preview-ipc.js";
import { WorkspaceFileService } from "../workspace-files/service.js";
import { downloadGeneratedImageToDesktop } from "./generated-image-download.js";
import type { OmpIpcInvokeEvent } from "../ipc.js";
import type { registerOmpDesktopIpc } from "./desktop-ipc.js";

export function registerDesktopFileIpc(
  dependencies: Parameters<typeof registerOmpDesktopIpc>[0],
  trusted: (event: OmpIpcInvokeEvent) => void,
): void {
  const chosenDirectories = new Set<string>();
  registerDesktopHtmlPreviewIpc(dependencies, trusted, chosenDirectories);
  dependencies.ipcMain.handle(IPC_CHANNELS.folderTrust, async (event, raw) => {
    trusted(event);
    const command = folderTrustCommandSchema.parse(raw);
    if (command.action === "prepare" && !chosenDirectories.has(command.path) &&
        !(command.projectEdit && await dependencies.projection.isSavedProjectSource(command.path)))
      throw new Error("请先通过系统选择器选择文件夹。");
    return folderTrustResultSchema.parse(command.action === "prepare"
      ? await dependencies.projection.folderTrust.prepare(command.path, command.projectEdit)
      : await dependencies.projection.folderTrust.respond(command.id, command.allow));
  });
  const files = new WorkspaceFileService(
    (command) =>
      dependencies.projection.workspaceFileAccess(command, chosenDirectories),
    (fact) => dependencies.projection.recordFileOperation(fact),
  );
  dependencies.ipcMain.handle(
    IPC_CHANNELS.workspaceFiles,
    async (event, raw) => {
      trusted(event);
      return workspaceFileResultSchema.parse(
        await files.execute(workspaceFileCommandSchema.parse(raw)),
      );
    },
  );
  function attachmentLimit(raw: unknown): number {
    return z
      .number()
      .int()
      .min(1)
      .max(MAX_ATTACHMENTS)
      .parse(raw ?? MAX_ATTACHMENTS);
  }

  async function attachmentOwner(
    raw: unknown,
  ): Promise<ChatAttachmentOwner | undefined> {
    if (raw === undefined) return undefined;
    const owner = chatAttachmentOwnerSchema.parse(raw);
    if (
      owner.kind === "chat-session" &&
      (await dependencies.projection.index.get(owner.sessionId))?.kind !==
        "chat"
    )
      throw new Error("Attachment owner is not a Chat");
    return owner;
  }
  dependencies.ipcMain.handle(IPC_CHANNELS.chooseDirectory, async (event) => {
    trusted(event);
    const selected = await dependencies.chooseDirectory();
    if (selected) chosenDirectories.add(selected);
    return selected;
  });
  dependencies.ipcMain.handle(
    IPC_CHANNELS.suggestProjectFiles,
    async (event, rawCwd, rawPath) => {
      trusted(event);
      if (
        typeof rawCwd !== "string" ||
        (rawPath !== undefined && typeof rawPath !== "string") ||
        !dependencies.suggestProjectFiles
      )
        return { suggestions: [] };
      return suggestFilesResultSchema.parse({
        suggestions: await dependencies.suggestProjectFiles(rawCwd, rawPath),
      });
    },
  );
  dependencies.ipcMain.handle(
    IPC_CHANNELS.readProjectFilePreview,
    async (event, rawCwd, rawPath) => {
      trusted(event);
      if (
        typeof rawCwd !== "string" ||
        typeof rawPath !== "string" ||
        !dependencies.readProjectFilePreview
      )
        throw new Error("Project file preview is unavailable");
      return projectFilePreviewSchema.parse(
        await dependencies.readProjectFilePreview(rawCwd, rawPath),
      );
    },
  );
  dependencies.ipcMain.handle(
    IPC_CHANNELS.chooseAttachments,
    async (event, rawLimit, rawOwner) => {
      trusted(event);
      return dependencies.attachments.selectPending(
        attachmentLimit(rawLimit),
        await attachmentOwner(rawOwner),
      );
    },
  );
  dependencies.ipcMain.handle(
    IPC_CHANNELS.dropAttachments,
    async (event, rawPaths, rawLimit, rawOwner) => {
      trusted(event);
      const paths = z
        .array(z.string().min(1).max(4096))
        .max(MAX_ATTACHMENTS)
        .parse(rawPaths);
      return dependencies.attachments.stagePaths(
        paths,
        attachmentLimit(rawLimit),
        await attachmentOwner(rawOwner),
      );
    },
  );
  dependencies.ipcMain.handle(
    IPC_CHANNELS.dropItems,
    async (event, rawPaths, rawLimit, rawOwner, rawExistingFolders) => {
      trusted(event);
      const paths = z
        .array(z.string().min(1).max(4096))
        .max(MAX_ATTACHMENTS)
        .parse(rawPaths);
      const existingFolderIds = z
        .array(z.string().uuid())
        .max(MAX_ATTACHMENTS)
        .optional()
        .parse(rawExistingFolders);
      try {
        if (!dependencies.attachments.stageMixed)
          throw new Error("文件夹引用暂不可用。");
        return dropItemsResultSchema.parse(
          await dependencies.attachments.stageMixed(
            paths,
            attachmentLimit(rawLimit),
            await attachmentOwner(rawOwner),
            existingFolderIds,
          ),
        );
      } catch (error) {
        // A rejected batch is a normal user outcome; the draft stays intact.
        return dropItemsResultSchema.parse({
          ok: false,
          error:
            error instanceof Error
              ? error.message.slice(0, 500)
              : "拖入内容无效。",
        });
      }
    },
  );
  dependencies.ipcMain.handle(
    IPC_CHANNELS.pasteAttachments,
    async (event, rawItems, rawLimit, rawOwner) => {
      trusted(event);
      const limit = attachmentLimit(rawLimit);
      try {
        if (!Array.isArray(rawItems)) throw new Error("粘贴内容无效。");
        return pasteAttachmentsResultSchema.parse({
          ok: true,
          attachments: await dependencies.attachments.pastePending(
            rawItems,
            limit,
            await attachmentOwner(rawOwner),
          ),
        });
      } catch (error) {
        return pasteAttachmentsResultSchema.parse({
          ok: false,
          error:
            error instanceof Error
              ? error.message.slice(0, 500)
              : "粘贴内容无效。",
        });
      }
    },
  );
  dependencies.ipcMain.handle(IPC_CHANNELS.revealAttachment, async (event, raw) => {
    trusted(event);
    const request = attachmentPreviewRequestSchema.parse(raw);
    if (!(await dependencies.projection.index.get(request.sessionId)))
      throw new Error("Session was not found in the OMP host index");
    if (!dependencies.attachments.resolveForReveal || !dependencies.nativeHost)
      throw new Error("Attachment reveal is unavailable");
    const path = await dependencies.attachments.resolveForReveal(request.sessionId, request.attachment);
    await dependencies.nativeHost.revealInFolder(path);
  });
  dependencies.ipcMain.handle(
    IPC_CHANNELS.previewAttachment,
    async (event, raw) => {
      trusted(event);
      const request = attachmentPreviewRequestSchema.parse(raw);
      if (!(await dependencies.projection.index.get(request.sessionId)))
        throw new Error("Session was not found in the OMP host index");
      return attachmentPreviewSchema.parse(
        await dependencies.attachments.preview(
          request.sessionId,
          request.attachment,
        ),
      );
    },
  );
  dependencies.ipcMain.handle(
    IPC_CHANNELS.previewPendingAttachment,
    async (event, raw) => {
      trusted(event);
      const request = pendingAttachmentPreviewRequestSchema.parse(raw);
      if (
        request.sessionId &&
        !(await dependencies.projection.index.get(request.sessionId))
      )
        throw new Error("Session was not found in the OMP host index");
      if (!dependencies.attachments.previewStaged)
        throw new Error("Pending attachment previews are unavailable");
      return attachmentPreviewSchema.parse(
        await dependencies.attachments.previewStaged(
          request.attachment,
          request.sessionId,
        ),
      );
    },
  );
  dependencies.ipcMain.handle(
    IPC_CHANNELS.previewGeneratedImage,
    async (event, raw) => {
      trusted(event);
      const request = generatedImagePreviewRequestSchema.parse(raw);
      const image = await dependencies.projection.readSessionGeneratedImage(
        request.sessionId,
        request.entryId,
        request.index,
      );
      if (!image) throw new Error("生成图片不在当前会话记录里。");
      return generatedImagePreviewSchema.parse({
        mimeType: image.mimeType,
        data: image.bytes.toString("base64"),
      });
    },
  );
  dependencies.ipcMain.handle(
    IPC_CHANNELS.downloadGeneratedImage,
    async (event, raw) => {
      trusted(event);
      const request = generatedImagePreviewRequestSchema.parse(raw);
      const operationId = randomUUID();
      const record = (outcome: "succeeded" | "failed") => {
        try {
          dependencies.projection.recordFileOperation({
            operationId,
            action: "create",
            outcome,
            ...(outcome === "failed" ? { reason: "unknown" as const } : {}),
          });
        } catch {
          /* Diagnostics never change the download result. */
        }
      };
      try {
        const image = await dependencies.projection.readSessionGeneratedImage(
          request.sessionId,
          request.entryId,
          request.index,
        );
        if (!image) throw new Error("生成图片不在当前会话记录里。");
        if (!dependencies.getDesktopDirectory)
          throw new Error("桌面下载不可用。");
        await downloadGeneratedImageToDesktop(
          dependencies.getDesktopDirectory(),
          image,
        );
        record("succeeded");
        return generatedImageSaveResultSchema.parse({ saved: true });
      } catch (error) {
        record("failed");
        throw error;
      }
    },
  );
  dependencies.ipcMain.handle(
    IPC_CHANNELS.saveGeneratedImage,
    async (event, raw) => {
      trusted(event);
      const request = generatedImagePreviewRequestSchema.parse(raw);
      const image = await dependencies.projection.readSessionGeneratedImage(
        request.sessionId,
        request.entryId,
        request.index,
      );
      if (!image) throw new Error("生成图片不在当前会话记录里。");
      if (!dependencies.chooseGeneratedImagePath)
        throw new Error("另存不可用。");
      const extension = generatedImageFileExtension(image.mimeType);
      const destination = await dependencies.chooseGeneratedImagePath(
        image.suggestedName,
        extension,
      );
      if (!destination)
        return generatedImageSaveResultSchema.parse({ saved: false });
      await writeFile(destination, image.bytes);
      return generatedImageSaveResultSchema.parse({ saved: true });
    },
  );
}
