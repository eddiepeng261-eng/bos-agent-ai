import { z } from "zod";
import { fileResourceSchema } from "./workspace-files.js";

export const HTML_PREVIEW_CHANNEL = "bosagent:html-preview";
export { isHtmlPreview } from "./workspace-files.js";
export const isOfficeDocument = (path: string) =>
  /\.(docx?|xlsx?|pptx?)$/i.test(path);
export type HtmlFileOpen = "preview" | "source" | "external";

const destination = {
  resource: fileResourceSchema,
  path: z.string().min(1).max(4096),
};
export const htmlPreviewCommandSchema = z.discriminatedUnion("action", [
  z
    .object({
      ...destination,
      action: z.literal("prepare"),
      english: z.boolean(),
    })
    .strict(),
  z
    .object({
      ...destination,
      action: z.literal("external"),
      english: z.boolean(),
    })
    .strict(),
  z.object({ ...destination, action: z.literal("openDocument") }).strict(),
  z.object({ action: z.literal("release"), id: z.string().uuid() }).strict(),
]);
export type HtmlPreviewCommand = z.infer<typeof htmlPreviewCommandSchema>;
export const htmlPreviewResultSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("preview"),
      id: z.string().uuid(),
      url: z.string().max(300),
      version: z.string(),
      limited: z.boolean(),
    })
    .strict(),
  z.object({ kind: z.literal("done") }).strict(),
]);
export type HtmlPreviewResult = z.infer<typeof htmlPreviewResultSchema>;
