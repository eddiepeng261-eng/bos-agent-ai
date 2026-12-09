import { OFFICE_PREVIEW_LIMIT, officePreviewFormat } from "../shared/workspace-files.js";
import { officePreviewData, officeTooLarge } from "./workspace-files/office-preview.js";
import { readBounded, FileOperationError } from "./workspace-files/paths.js";
import {
  chmod,
  copyFile,
  link,
  mkdir,
  lstat,
  readFile,
  readdir,
  realpath,
  rmdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createHash } from "node:crypto";
import { z } from "zod";
import { conversationReferenceRangesSchema } from "../shared/composer-shortcuts.js";
import { imageMimeType } from "../shared/image-type.js";
import { basename, dirname, extname, isAbsolute, join, relative, sep } from "node:path";
import {
  MAX_ATTACHMENTS,
  attachmentPreviewRequestSchema,
  fileAttachmentSchema,
  pendingAttachmentPreviewRequestSchema,
  type AttachmentPath,
  type AttachmentPreview,
  type AttachmentPreviewRequest,
  type FileAttachment,
} from "../shared/attachments";

interface StagedAttachmentRecord extends FileAttachment {
  file?: string;
  path?: string;
}

const STAGED_ATTACHMENT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** Main owns attachment identities and path references, never user file bytes. */
export class AttachmentStore {
  constructor(private root: string) {}

  async persist(sessionId: string, attachment: AttachmentPath) {
    attachmentPreviewRequestSchema.parse({sessionId, attachment: {id: attachment.id, name: attachment.name, size: attachment.size}});
    if (!isAbsolute(attachment.path)) throw new Error("Invalid attachment path");
    await mkdir(join(this.root, sessionId), {recursive: true, mode: 0o700});
    await this.writeSessionRecord(sessionId, attachment);
    return attachment;
  }

  /** Cross-device imports retain their existing owned copy, independent of SDK cache eviction. */
  async persistImported(sessionId: string, attachment: AttachmentPath) {
    attachmentPreviewRequestSchema.parse({sessionId, attachment: {id: attachment.id, name: attachment.name, size: attachment.size}});
    const path = this.pathFor(sessionId, attachment.id);
    const info = await fileInfo(attachment.path);
    if (!info?.isFile() || info.size !== attachment.size) throw new Error("resource_size_mismatch");
    await mkdir(join(this.root, sessionId), {recursive: true, mode: 0o700});
    if (path !== attachment.path) await copyFile(attachment.path, path);
    await chmod(path, 0o600);
    return this.persist(sessionId, {...attachment, path});
  }

  async discardSessionCopy(sessionId: string, attachmentId: string): Promise<void> {
    const validSession = attachmentPreviewRequestSchema.parse({
      sessionId,
      attachment: { id: attachmentId, name: "attachment", size: 1 },
    });
    const path = this.pathFor(validSession.sessionId, validSession.attachment.id);
    await Promise.all([rm(path, { force: true }), rm(`${path}.json`, { force: true })]);
    await rmdir(join(this.root, validSession.sessionId)).catch(() => undefined);
  }

  async preview(raw: AttachmentPreviewRequest): Promise<AttachmentPreview> {
    const request = attachmentPreviewRequestSchema.parse(raw);
    const stored = await this.resolveSessionCopy(request.sessionId, request.attachment.id);
    if (!stored || stored.name !== request.attachment.name || stored.size !== request.attachment.size)
      throw new Error("附件预览已失效，请重新发送文件。");
    const info = await fileInfo(stored.path);
    if (!info?.isFile()) throw new Error("附件预览已失效，请重新发送文件。");
    return this.previewFile(request.attachment, stored.path);
  }

  private async previewFile(attachment: FileAttachment, path: string): Promise<AttachmentPreview> {
    let preview: AttachmentPreview;
    try {
      const bytes = officePreviewFormat(attachment.name)
        ? (await readBounded(await realpath(dirname(path)), basename(path), OFFICE_PREVIEW_LIMIT)).bytes
        : await readFile(path);
      preview = await previewAttachmentBytes(attachment, bytes);
    } catch (error) {
      if (!(error instanceof FileOperationError) || error.code !== "limit") throw error;
      preview = { kind: "unavailable", attachment, reason: officeTooLarge };
    }
    const child = relative(this.root, path);
    // Imported copies and clipboard storage are private app paths, not user origins.
    const external = isAbsolute(child) || child === ".." || child.startsWith(`..${sep}`);
    return external ? {...preview, location: {displayPath: path}} : preview;
  }

  async previewStaged(
    raw: FileAttachment,
    sessionId?: string,
  ): Promise<AttachmentPreview> {
    const { attachment } = pendingAttachmentPreviewRequestSchema.parse({
      attachment: raw,
      sessionId,
    });
    const staged = (await this.loadStaged()).find(
      (item) =>
        item.id === attachment.id &&
        item.name === attachment.name &&
        item.size === attachment.size,
    );
    if (staged) {
      try {
        return await this.previewFile(attachment, staged.path);
      } catch (error) {
        // completePrompt can remove staging after loadStaged resolved. Only
        // that disappearance may fall through to the validated session copy.
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    if (sessionId) {
      const bound = await this.resolveSessionCopy(sessionId, attachment.id);
      if (bound && bound.name === attachment.name && bound.size === attachment.size)
        return this.preview({ sessionId, attachment });
    }
    throw new Error("待发送附件预览已失效，请重新添加文件。");
  }

  /** Directory holding selected files that were not sent yet. */
  get stagedRoot() {
    return join(this.root, "inbox");
  }

  /** Register an existing file without copying or checking for changes. */
  async stageFile(attachment: AttachmentPath): Promise<AttachmentPath> {
    if (!isAbsolute(attachment.path)) throw new Error("Invalid attachment path");
    await this.writeStagedRecord(attachment, attachment.path);
    return attachment;
  }

  /**
   * Store clipboard bytes using the same durable pending-attachment format as
   * picked files, so the renderer's attachment id remains valid across a main
   * process restart.
   */
  async stageBytes(
    attachment: FileAttachment,
    bytes: Uint8Array,
    extension: string,
  ): Promise<AttachmentPath> {
    if (bytes.byteLength !== attachment.size) throw new Error("粘贴内容无效。");
    const directory = join(this.root, "clipboard");
    await mkdir(directory, {recursive: true, mode: 0o700});
    const path = join(directory, `${attachment.id}${safeExtension(attachment.name) || extension}`);
    await writeFile(path, bytes, { mode: 0o600 });
    await chmod(path, 0o600);
    await this.writeStagedRecord(attachment, path);
    return { ...attachment, path };
  }

  /** Recover pending attachment ids after the main process is restarted. */
  async loadStaged(): Promise<AttachmentPath[]> {
    let entries: string[];
    try {
      entries = await readdir(this.stagedRoot);
    } catch {
      return [];
    }
    const attachments: AttachmentPath[] = [];
    for (const entry of entries) {
      if (!stagedMetadataId(entry)) continue;
      const metadataPath = join(this.stagedRoot, entry);
      const record = await this.readStagedRecord(metadataPath);
      if (!record) {
        await rm(metadataPath, { force: true });
        continue;
      }
      const path = record.path ?? join(this.stagedRoot, record.file!);
      attachments.push({
        id: record.id,
        name: record.name,
        size: record.size,
        path,
      });
    }
    return attachments;
  }

  /** Remove pending files which no renderer can still reference. */
  async pruneStaged(maxAgeMs = STAGED_ATTACHMENT_MAX_AGE_MS): Promise<void> {
    let entries: string[];
    try {
      entries = await readdir(this.stagedRoot);
    } catch {
      return;
    }
    const now = Date.now();
    for (const entry of entries) {
      if (!stagedMetadataId(entry)) continue;
      const metadataPath = join(this.stagedRoot, entry);
      const metadata = await fileInfo(metadataPath);
      if (!metadata || now - metadata.mtimeMs <= maxAgeMs) continue;
      const record = await this.readStagedRecord(metadataPath);
      await rm(metadataPath, { force: true });
      // Path references never authorize deleting a user file or a shared clipboard original.
      void record;
    }
  }

  /** Consume pending references only; the accepted session/upload still uses the original. */
  async discardStaged(path: string, id?: string): Promise<void> {
    const entries = await this.loadStaged();
    await Promise.all(entries.filter(item => item.path === path && (!id || item.id === id)).map(item =>
      rm(this.stagedMetadataPath(item.id), {force: true})));
  }

  private stagedMetadataPath(id: string) {
    return join(this.stagedRoot, `${id}.json`);
  }

  private async writeStagedRecord(
    attachment: FileAttachment,
    path: string,
  ): Promise<void> {
    const record: StagedAttachmentRecord = {
      id: attachment.id,
      name: attachment.name,
      size: attachment.size,
      path,
    };
    const metadataPath = this.stagedMetadataPath(attachment.id);
    await mkdir(this.stagedRoot, {recursive: true, mode: 0o700});
    await writeFile(metadataPath, JSON.stringify(record), { mode: 0o600 });
    await chmod(metadataPath, 0o600);
  }

  private async readStagedRecord(
    metadataPath: string,
  ): Promise<StagedAttachmentRecord | null> {
    try {
      const raw = JSON.parse(await readFile(metadataPath, "utf8")) as unknown;
      if (!raw || typeof raw !== "object") return null;
      const { file, path, ...attachment } = raw as Record<string, unknown>;
      const parsed = fileAttachmentSchema.safeParse(attachment);
      if (
        !parsed.success ||
        !(typeof path === "string" && isAbsolute(path)) &&
        !(typeof file === "string" && file === basename(file) && stagedAttachmentId(file) === parsed.data.id)
      )
        return null;
      return { ...parsed.data, ...(typeof path === "string" ? {path} : {file: file as string}) };
    } catch {
      return null;
    }
  }

  private pathFor(sessionId: string, attachmentId: string) {
    // Both values have passed UUID validation at the IPC boundary. Keeping the
    // stored name out of the path also prevents filenames from becoming paths.
    return join(this.root, sessionId, attachmentId);
  }

  async resolveSessionCopy(sessionId: string, id: string): Promise<AttachmentPath | null> {
    const request = attachmentPreviewRequestSchema.parse({ sessionId, attachment: { id, name: "attachment", size: 1 } });
    try {
      const path = this.pathFor(request.sessionId, request.attachment.id);
      const raw = JSON.parse(await readFile(`${path}.json`, "utf8"));
      const {path: source, ...display} = raw;
      const metadata = fileAttachmentSchema.parse(display);
      if (source !== undefined && (typeof source !== "string" || !isAbsolute(source))) return null;
      return metadata.id === id ? {...metadata, path: source ?? path} : null;
    } catch { return null; }
  }

  private async writeSessionRecord(sessionId: string, attachment: AttachmentPath): Promise<void> {
    const path = `${this.pathFor(sessionId, attachment.id)}.json`;
    const metadata = fileAttachmentSchema.parse({id: attachment.id, name: attachment.name, size: attachment.size});
    await writeFile(path, JSON.stringify({...metadata, path: attachment.path}), {mode: 0o600});
    await chmod(path, 0o600);
  }

  async savePromptMetadata(sessionId: string, message: string, text: string, attachments: FileAttachment[], presentation?: PromptPresentation): Promise<void> {
    ompInputSession(sessionId);
    const directory = join(this.root, sessionId, "inputs");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const path = join(directory, `${promptDigest(message)}.json`);
    const metadata = promptMetadataSchema.parse({ text, attachments, ...presentation });
    await writeFile(path, JSON.stringify(metadata), { mode: 0o600 });
    await chmod(path, 0o600);
    if (presentation?.submissionId && presentation.referenceRanges)
      await link(path, join(directory, `${promptDigest(submissionMetadataKey(presentation.submissionId))}.json`))
        .catch(error => { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; });
  }

  /** Copy only validated session records; never follow links into another data root. */
  async cloneSession(sourceId: string, targetId: string): Promise<void> {
    ompInputSession(sourceId);
    ompInputSession(targetId);
    if (sourceId === targetId) throw new Error("Attachment fork must have a new session id");
    const source = join(this.root, sourceId);
    const names = await readdir(source).catch(error => { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; });
    if ((await lstat(source).catch(() => null))?.isSymbolicLink()) throw new Error("Attachment session directory is invalid");
    const copy = async (from: string, to: string, maxSize: number) => {
      const info = await lstat(from);
      if (!info.isFile() || info.isSymbolicLink() || info.size > maxSize) throw new Error("Attachment fork contains an invalid record");
      await copyFile(from, to);
      await chmod(to, 0o600);
    };
    if (!names.length) return;
    const target = join(this.root, targetId);
    await mkdir(target, { mode: 0o700 });
    for (const name of names) {
      if (name === "inputs") {
        const inputs = join(source, name);
        const info = await lstat(inputs);
        if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Attachment inputs directory is invalid");
        await mkdir(join(target, name), { mode: 0o700 });
        for (const input of await readdir(inputs)) {
          if (!/^[a-f0-9]{64}\.json$/.test(input)) throw new Error("Attachment prompt record is invalid");
          await copy(join(inputs, input), join(target, name, input), 1_000_000);
          promptMetadataSchema.parse(JSON.parse(await readFile(join(target, name, input), "utf8")));
        }
      } else {
        if (!/^[0-9a-f-]{36}(?:\.json)?$/i.test(name)) throw new Error("Attachment fork record is invalid");
        await copy(join(source, name), join(target, name), name.endsWith(".json") ? 10_000 : 50_000_000);
        if (name.endsWith(".json")) {
          const {path, ...metadata} = JSON.parse(await readFile(join(target, name), "utf8"));
          fileAttachmentSchema.parse(metadata);
          if (path !== undefined && (typeof path !== "string" || !isAbsolute(path))) throw new Error("Invalid attachment reference");
        }
      }
    }
  }
}

const promptPresentationSchema = z.object({
  referenceRanges: conversationReferenceRangesSchema.optional(),
  submissionId: z.string().min(1).max(200).optional(),
});
export type PromptPresentation = z.infer<typeof promptPresentationSchema>;
const promptMetadataSchema = promptPresentationSchema.extend({
  text: z.string().max(100000), attachments: z.array(fileAttachmentSchema).max(MAX_ATTACHMENTS),
}).strict();
function ompInputSession(sessionId: string) { attachmentPreviewRequestSchema.shape.sessionId.parse(sessionId); }
function promptDigest(message: string) { return createHash("sha256").update(message).digest("hex"); }
function submissionMetadataKey(id: string) { return `\0submission:${id}`; }
export function readPromptSubmissionMetadata(root: string, sessionId: string, id: string) {
  return readPromptMetadata(root, sessionId, submissionMetadataKey(id));
}
export async function readPromptMetadata(root: string, sessionId: string, message: string): Promise<z.infer<typeof promptMetadataSchema> | null> {
  ompInputSession(sessionId);
  try {
    return promptMetadataSchema.parse(JSON.parse(await readFile(join(root, sessionId, "inputs", `${promptDigest(message)}.json`), "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error("OMP prompt display metadata is invalid");
  }
}

function safeExtension(name: string) {
  const extension = extname(name).toLowerCase();
  return /^\.[a-z0-9]{1,8}$/.test(extension) ? extension : "";
}

function stagedAttachmentId(filename: string) {
  const match = filename.match(
    /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.attachment(?:\.[a-z0-9]{1,8})?$/i,
  );
  return match?.[1] ?? null;
}

function stagedMetadataId(filename: string) {
  const match = filename.match(
    /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/i,
  );
  return match?.[1] ?? null;
}

async function fileInfo(path: string) {
  try {
    return await stat(path);
  } catch {
    return null;
  }
}

export function isPdf(bytes: Uint8Array) {
  return (
    bytes.length >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  );
}


function utf8Text(bytes: Uint8Array) {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

export async function previewAttachmentBytes(attachment: FileAttachment, bytes: Buffer): Promise<AttachmentPreview> {
  const format = officePreviewFormat(attachment.name);
  if (format) {
    const preview = await officePreviewData(format, bytes);
    return "reason" in preview
      ? { kind: "unavailable", attachment, ...preview }
      : { kind: "office", attachment, ...preview };
  }
  if (isPdf(bytes))
    return {
      kind: "pdf",
      attachment,
      mimeType: "application/pdf",
      data: bytes.toString("base64"),
    };
  const mimeType = imageMimeType(bytes);
  if (mimeType)
    return {
      kind: "image",
      attachment,
      mimeType,
      data: bytes.toString("base64"),
    };
  const text = utf8Text(bytes);
  const extension = extname(attachment.name).toLowerCase();
  const audioTypes: Record<string, "audio/mpeg" | "audio/wav" | "audio/ogg" | "audio/mp4"> = {
    ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".m4a": "audio/mp4",
  };
  const audio = audioTypes[extension];
  if (audio) return {kind: "audio", attachment, mimeType: audio, data: bytes.toString("base64")};
  const isoVideo = [".mp4", ".m4v", ".mov"].includes(extension) && bytes.length >= 12 && bytes.toString("ascii", 4, 8) === "ftyp";
  const webVideo = extension === ".webm" && bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  if (isoVideo || webVideo)
    return {kind: "video", attachment, mimeType: webVideo ? "video/webm" : extension === ".mov" ? "video/quicktime" : "video/mp4",
      data: bytes.toString("base64")};
  if (text !== null)
    return {
      kind: "text",
      attachment,
      text: text.slice(0, 512_000),
      truncated: text.length > 512_000,
    };
  return {
    kind: "unavailable",
    attachment,
    reason: "此文件格式暂不支持内置预览。",
  };
}
