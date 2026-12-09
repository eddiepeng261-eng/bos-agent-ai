import { z } from "zod";
import { fileResourceSchema, officePreviewFields } from "./workspace-files";

export const MAX_ATTACHMENTS = 10;
export const MAX_ATTACHMENT_BYTES = 200 * 1000 * 1000;
export const MAX_TEXT_PREVIEW_CHARACTERS = 512_000;
const MAX_BINARY_PREVIEW_CHARACTERS =
  Math.ceil((MAX_ATTACHMENT_BYTES * 4) / 3) + 1024;

export const fileAttachmentSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string().trim().min(1).max(240),
    size: z.number().int().min(1).max(MAX_ATTACHMENT_BYTES),
  })
  .strict();

/**
 * A local folder reference is display metadata only: it never carries a path,
 * byte size or URL, and it never enters the SDK resource upload flow.
 */
export const folderAttachmentSchema = z
  .object({
    id: z.string().uuid(),
    kind: z.literal("folder"),
    name: z.string().trim().min(1).max(240),
    access: z.literal("pc_local"),
  })
  .strict();

/** Composer items keep files and folders as a discriminated union. */
export type ComposerItem = FileAttachment | FolderAttachment;
export const composerItemSchema = z.union([
  fileAttachmentSchema,
  folderAttachmentSchema,
]);
export const isFolderItem = (item: ComposerItem): item is FolderAttachment =>
  "kind" in item && item.kind === "folder";

/**
 * Mixed drop admission is atomic; a tagged result keeps rejections (unsupported
 * items, duplicates, chat sessions) out of the generic IPC error path.
 */
export const dropItemsResultSchema = z.discriminatedUnion("ok", [
  z
    .object({
      ok: z.literal(true),
      items: z.array(composerItemSchema).max(MAX_ATTACHMENTS),
    })
    .strict(),
  z
    .object({
      ok: z.literal(false),
      error: z.string().trim().min(1).max(500),
    })
    .strict(),
]);

/**
 * Paste validation is a normal user outcome. Returning it as a tagged result
 * keeps ipcMain.handle from logging an error for every rejected paste.
 */
export const pasteAttachmentsResultSchema = z.discriminatedUnion("ok", [
  z
    .object({
      ok: z.literal(true),
      attachments: z.array(fileAttachmentSchema).max(MAX_ATTACHMENTS),
    })
    .strict(),
  z
    .object({
      ok: z.literal(false),
      error: z.string().trim().min(1).max(500),
    })
    .strict(),
]);

/** A Main-authorized path; display metadata never grants filesystem access. */
export const attachmentPathSchema = fileAttachmentSchema
  .extend({ path: z.string().min(1).max(4096) })
  .strict();

/** A renderer request for a file that was previously sent in this session. */
export const attachmentPreviewRequestSchema = z
  .object({
    sessionId: z.string().uuid(),
    attachment: fileAttachmentSchema,
  })
  .strict();

/** A pending preview may use its session copy after staging has been consumed. */
export const pendingAttachmentPreviewRequestSchema = z
  .object({
    attachment: fileAttachmentSchema,
    sessionId: z.string().uuid().optional(),
  })
  .strict();

export const ompAttachmentSessionRequestSchema = z.object({
  sessionId: z.string().uuid(),
}).strict();

/**
 * Preview bytes are returned only for the selected file and stay in renderer
 * memory. Location metadata is display-only; workspace access is separately
 * reauthorized by workspaceFiles when opening or saving.
 */
const previewIdentity = {
  attachment: fileAttachmentSchema,
  location: z.object({
    displayPath: z.string().min(1).max(4096).optional(),
    workspaceFile: z.object({ resource: fileResourceSchema, path: z.string().min(1).max(4096) }).strict().optional(),
  }).strict().optional(),
};
export const attachmentPreviewSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("office"), ...previewIdentity, ...officePreviewFields }).strict(),
  z.object({
    kind: z.literal("audio"),
    ...previewIdentity,
    mimeType: z.enum(["audio/mpeg", "audio/wav", "audio/ogg", "audio/mp4"]),
    data: z.string().max(MAX_BINARY_PREVIEW_CHARACTERS),
  }).strict(),
  z.object({
    kind: z.literal("video"),
    ...previewIdentity,
    mimeType: z.enum(["video/mp4", "video/quicktime", "video/webm"]),
    data: z.string().max(MAX_BINARY_PREVIEW_CHARACTERS),
  }).strict(),
  z
    .object({
      kind: z.literal("text"),
      ...previewIdentity,
      text: z.string().max(MAX_TEXT_PREVIEW_CHARACTERS),
      truncated: z.boolean(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("image"),
      ...previewIdentity,
      mimeType: z.enum(["image/png", "image/jpeg", "image/gif", "image/webp"]),
      data: z.string().max(MAX_BINARY_PREVIEW_CHARACTERS),
    })
    .strict(),
  z
    .object({
      kind: z.literal("pdf"),
      ...previewIdentity,
      mimeType: z.literal("application/pdf"),
      data: z.string().max(MAX_BINARY_PREVIEW_CHARACTERS),
    })
    .strict(),
  z
    .object({
      kind: z.literal("unavailable"),
      ...previewIdentity,
      reason: z.string().min(1).max(240),
    })
    .strict(),
]);

export type FileAttachment = z.infer<typeof fileAttachmentSchema>;
export type FolderAttachment = z.infer<typeof folderAttachmentSchema>;
export type DropItemsResult = z.infer<typeof dropItemsResultSchema>;
export type PasteAttachmentsResult = z.infer<
  typeof pasteAttachmentsResultSchema
>;
export type AttachmentPath = z.infer<typeof attachmentPathSchema>;
export type AttachmentPreviewRequest = z.infer<
  typeof attachmentPreviewRequestSchema
>;
export type PendingAttachmentPreviewRequest = z.infer<
  typeof pendingAttachmentPreviewRequestSchema
>;
export type AttachmentPreview = z.infer<typeof attachmentPreviewSchema>;
