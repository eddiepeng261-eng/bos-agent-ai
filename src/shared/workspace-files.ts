import { z } from "zod";

export const OFFICE_PREVIEW_LIMIT = 8 * 1024 * 1024;
const officePreviewFormatSchema = z.enum(["docx", "xlsx", "pptx"]);
export type OfficePreviewFormat = z.infer<typeof officePreviewFormatSchema>;

export function officePreviewFormat(
  path: string,
): OfficePreviewFormat | undefined {
  const format = path.match(/\.(docx|xlsx|pptx)$/i)?.[1]?.toLowerCase();
  return format as OfficePreviewFormat | undefined;
}

export const officePreviewFields = {
  format: officePreviewFormatSchema,
  data: z
    .string()
    .min(1)
    .max(4 * Math.ceil(OFFICE_PREVIEW_LIMIT / 3)),
};

export const FILE_TEXT_LIMIT = 2 * 1024 * 1024;
export const FILE_MEDIA_LIMIT = 16 * 1024 * 1024;
export const isHtmlPreview = (path: string) => /\.html?$/i.test(path);
const path = z.string().max(4096);
export const fileResourceSchema = z
  .object({
    sessionId: z.string().uuid().nullable(),
    cwd: z.string().min(1).max(4096),
    hasWorkspace: z.boolean(),
  })
  .strict();
export type FileResource = Readonly<z.infer<typeof fileResourceSchema>>;
const base = { resource: fileResourceSchema };
export const workspaceFileCommandSchema = z.discriminatedUnion("action", [
  z
    .object({
      ...base,
      action: z.literal("list"),
      path,
      showIgnored: z.boolean(),
      offset: z.number().int().min(0).max(100_000).default(0),
    })
    .strict(),
  z
    .object({
      ...base,
      action: z.literal("search"),
      query: z.string().trim().min(1).max(200),
      showIgnored: z.boolean(),
      offset: z.number().int().min(0).max(10_000).default(0),
    })
    .strict(),
  z.object({ ...base, action: z.literal("read"), path }).strict(),
  z
    .object({
      ...base,
      action: z.literal("save"),
      path,
      text: z.string().max(FILE_TEXT_LIMIT),
      version: z.string().min(1).max(256),
    })
    .strict(),
  z
    .object({
      ...base,
      action: z.literal("create"),
      path,
      kind: z.enum(["file", "directory"]),
    })
    .strict(),
  z
    .object({ ...base, action: z.literal("move"), path, destination: path })
    .strict(),
  z
    .object({
      ...base,
      action: z.literal("sqlite"),
      path,
      query: z.string().min(1).max(10_000),
    })
    .strict(),
]);
export type WorkspaceFileCommand = z.infer<typeof workspaceFileCommandSchema>;
export type WorkspaceFileRead = Extract<
  WorkspaceFileCommand,
  { action: "list" | "search" | "read" | "sqlite" }
>;
export const fileEntrySchema = z
  .object({ path, kind: z.enum(["file", "directory"]) })
  .strict();
export type FileEntry = Readonly<z.infer<typeof fileEntrySchema>>;
export const fileContentSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("text"),
      text: z.string(),
      version: z.string(),
      eol: z.enum(["lf", "crlf", "mixed"]),
      bom: z.boolean(),
    })
    .strict(),
  z
    .object({
      type: z.enum(["image", "pdf", "audio", "video"]),
      data: z.string(),
      mimeType: z.string(),
    })
    .strict(),
  z.object({ type: z.literal("office"), ...officePreviewFields }).strict(),
  z.object({ type: z.literal("sqlite") }).strict(),
  z.object({ type: z.literal("unavailable"), reason: z.string() }).strict(),
]);
export type FileContent = Readonly<z.infer<typeof fileContentSchema>>;
export const workspaceFileResultSchema = z.union([
  z
    .object({
      ok: z.literal(false),
      code: z.enum([
        "denied",
        "conflict",
        "missing",
        "exists",
        "limit",
        "invalid",
        "unknown",
      ]),
      message: z.string(),
    })
    .strict(),
  z
    .object({
      ok: z.literal(true),
      kind: z.literal("entries"),
      entries: z.array(fileEntrySchema),
      nextOffset: z.number().nullable(),
      truncated: z.boolean(),
      writable: z.boolean(),
    })
    .strict(),
  z
    .object({
      ok: z.literal(true),
      kind: z.literal("content"),
      content: fileContentSchema,
      writable: z.boolean(),
    })
    .strict(),
  z
    .object({
      ok: z.literal(true),
      kind: z.literal("changed"),
      path,
      version: z.string().optional(),
    })
    .strict(),
  z
    .object({
      ok: z.literal(true),
      kind: z.literal("sqlite"),
      columns: z.array(z.string()),
      rows: z.array(z.array(z.string())),
      truncated: z.boolean(),
    })
    .strict(),
]);
type Result = z.infer<typeof workspaceFileResultSchema>;
export type WorkspaceFileResult = Readonly<
  | Exclude<Result, { kind: "entries" | "sqlite" | "content" }>
  | (Omit<Extract<Result, { kind: "entries" }>, "entries"> & {
      entries: readonly FileEntry[];
    })
  | (Omit<Extract<Result, { kind: "content" }>, "content"> & {
      content: FileContent;
    })
  | (Omit<Extract<Result, { kind: "sqlite" }>, "columns" | "rows"> & {
      columns: readonly string[];
      rows: readonly (readonly string[])[];
    })
>;
export interface WorkspaceFileBridge {
  workspaceFiles(command: WorkspaceFileCommand): Promise<WorkspaceFileResult>;
}
export interface WorkspaceFileReads {
  read(command: WorkspaceFileRead): Promise<WorkspaceFileResult>;
}

export const fileOperationSchema = z
  .object({
    operationId: z.string().uuid(),
    action: z.enum([
      "list",
      "search",
      "read",
      "save",
      "create",
      "move",
      "sqlite",
      "previewHtml",
      "openDocument",
    ]),
    outcome: z.enum(["succeeded", "failed"]),
    reason: z
      .enum([
        "denied",
        "conflict",
        "missing",
        "exists",
        "limit",
        "invalid",
        "unknown",
      ])
      .optional(),
  })
  .strict();
export type FileOperationFact = Readonly<z.infer<typeof fileOperationSchema>>;
