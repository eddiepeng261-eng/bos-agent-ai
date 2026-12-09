import { z } from "zod";
import { fileAttachmentSchema, MAX_ATTACHMENTS } from "./attachments";

export const MAX_SDK_UPLOAD_BYTES = 20_000_000;
export const inputMessagePrefix = "BOSAGENT_INPUT_V1\n";
export const inputMessageV2Prefix = "BOSAGENT_INPUT_V2\n";
export const inputFilesPrefix = "BOSAGENT_INPUT_FILES_V1\n";
const id = z.string().uuid();
const messageId = z.string().min(1).max(200);
const base = {version: z.literal(1), submission_id: id};
export const inputMessageSchema = z.object({
  ...base, text: z.string().max(100_000),
  files: z.array(fileAttachmentSchema).min(1).max(MAX_ATTACHMENTS),
}).strict().refine(value => new Set(value.files.map(file => file.id)).size === value.files.length);
export const inputFilesSchema = z.object({
  ...base, parent_id: messageId,
  files: z.array(z.object({id, message_id: messageId,
    type: z.union([z.literal(1), z.literal(4), z.literal(5)]),
  }).strict()).min(1).max(MAX_ATTACHMENTS),
}).strict();
export type InputMessage = z.infer<typeof inputMessageSchema>;
export type InputFiles = z.infer<typeof inputFilesSchema>;

/** V2 item names are display text only; they never carry path segments. */
const itemName = z.string().trim().min(1).max(240)
  .refine(name => !/[\u0000/\\]/.test(name) && name !== "." && name !== "..");
export const inputFolderItemSchema = z.object({
  id, kind: z.literal("folder"), name: itemName, access: z.literal("pc_local"),
}).strict();
export const inputFileItemSchema = z.object({
  id, kind: z.literal("file"), name: itemName, size: fileAttachmentSchema.shape.size,
}).strict();
export const inputItemSchema = z.discriminatedUnion("kind", [inputFileItemSchema, inputFolderItemSchema]);
export const inputMessageV2Schema = z.object({
  version: z.literal(2), submission_id: id,
  // Decimal string identity from the SDK binding; never a JS number.
  pc_device_id: z.string().regex(/^\d{1,20}$/),
  text: z.string().max(100_000),
  items: z.array(inputItemSchema).min(1).max(MAX_ATTACHMENTS),
}).strict()
  .refine(value => new Set(value.items.map(item => item.id)).size === value.items.length)
  .refine(value => value.items.some(item => item.kind === "folder"));
export type InputFolderItem = z.infer<typeof inputFolderItemSchema>;
export type InputFileItem = z.infer<typeof inputFileItemSchema>;
export type InputItem = z.infer<typeof inputItemSchema>;
export type InputMessageV2 = z.infer<typeof inputMessageV2Schema>;

export function encodeInputMessage(value: InputMessage): string {
  return inputMessagePrefix + JSON.stringify(inputMessageSchema.parse(value)).replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
}
export function encodeInputMessageV2(value: InputMessageV2): string {
  const encoded = inputMessageV2Prefix + JSON.stringify(inputMessageV2Schema.parse(value)).replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
  // The reader caps a manifest at 150,000 characters; never send a payload the
  // peer must reject. Fail loudly instead of truncating or splitting.
  if (encoded.length > 150_000) throw new Error("input_manifest_too_large");
  return encoded;
}
export function encodeInputFiles(value: InputFiles): string {
  return inputFilesPrefix + JSON.stringify(inputFilesSchema.parse(value));
}
function parse<T>(text: string, prefix: string, schema: z.ZodType<T>): T | null {
  if (!text.startsWith(prefix) || text.length > 150_000) return null;
  try { return schema.parse(JSON.parse(text.slice(prefix.length))); } catch { return null; }
}
export const parseInputMessage = (text: string) => parse(text, inputMessagePrefix, inputMessageSchema);
export const parseInputMessageV2 = (text: string) => parse(text, inputMessageV2Prefix, inputMessageV2Schema);
export const parseInputFiles = (text: string) => parse(text, inputFilesPrefix, inputFilesSchema);
