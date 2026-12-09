import { z } from "zod";
import { MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES } from "./attachments";
import { remoteUint64 } from "./remote-command";

export const resourceProtocol = "bosagent.resource.v1";
const uuid = z.string().uuid();
const basename = z.string().min(1).max(240).refine(value => !/[\\/\u0000]/.test(value) && value !== "." && value !== "..");
const url = z.string().url().max(16384).refine(value => new URL(value).protocol === "https:");
const metadata = z.object({
  original_name: basename,
  bytes: z.number().int().min(1).max(MAX_ATTACHMENT_BYTES),
  mime: z.string().max(200),
  width: z.number().int().nonnegative().optional(),
  height: z.number().int().nonnegative().optional(),
  duration_second: z.number().int().nonnegative().optional(),
  file_type: z.string().max(100).optional(),
}).strict();
const upload = z.object({
  message_type_id: z.union([z.literal(1), z.literal(4), z.literal(5)]),
  encrypt: z.record(z.string(), z.unknown()).refine(value => Object.keys(value).length > 0),
  object_url: url.optional(), thumb_url: url.optional(), image_url: url.optional(), video_url: url.optional(),
}).passthrough();
export const resourceGroupSchema = z.object({
  resource_group_id: uuid,
  message_type_id: z.union([z.literal(1), z.literal(4), z.literal(5)]),
  upload_result: upload,
  metadata,
  objects: z.array(z.object({field: z.enum(["object_url", "thumb_url", "image_url", "video_url"]),
    role: z.enum(["original", "thumbnail", "cover", "video", "file"]), download_name: basename}).strict()).max(3),
}).strict().superRefine((group, context) => {
  const required = resourceRoles(group.message_type_id);
  if (group.message_type_id !== group.upload_result.message_type_id ||
      group.objects.length !== required.length ||
      required.some(([field, role]) => !group.upload_result[field] ||
        group.objects.filter(object => object.field === field && object.role === role).length !== 1)) {
    context.addIssue({code: "custom", message: "Incomplete resource group"});
  }
});
export type ResourceGroup = z.infer<typeof resourceGroupSchema>;
export function resourceRoles(type: number): ["object_url" | "thumb_url" | "image_url" | "video_url", string][] {
  return type === 1 ? [["object_url", "original"], ["thumb_url", "thumbnail"]]
    : type === 4 ? [["video_url", "video"], ["image_url", "cover"], ["thumb_url", "thumbnail"]]
      : [["object_url", "file"]];
}
const envelope = { protocol: z.literal(resourceProtocol), request_id: uuid };
const submission = z.object({ submission_id: uuid, text: z.string().max(100000),
  queue_disposition: z.enum(["keep", "clear"]).optional(), instance_id: uuid.optional(),
  expected_queue_revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  attachment_ids: z.array(uuid).max(MAX_ATTACHMENTS).optional(), folder_ids: z.array(uuid).max(MAX_ATTACHMENTS).optional(),
  resources: z.array(resourceGroupSchema).min(1).max(MAX_ATTACHMENTS) }).strict()
  .refine(value => new Set(value.resources.map(group => group.resource_group_id)).size === value.resources.length);
export const resourceCommandSchema = z.discriminatedUnion("name", [
  z.object({...envelope, name: z.literal("resource.capabilities"), args: z.object({}).strict()}).strict(),
  z.object({...envelope, name: z.literal("resource.submit"), feed_id: remoteUint64, args: submission}).strict(),
  ...(["resource.get", "resource.retry", "resource.cancel"] as const).map(name => z.object({
    ...envelope, name: z.literal(name), feed_id: remoteUint64,
    args: z.object({submission_id: uuid, expected_revision: z.number().int().nonnegative().optional()}).strict(),
  }).strict()),
]);
export type ResourceCommand = z.infer<typeof resourceCommandSchema>;
export type ResourceSubmission = Extract<ResourceCommand, {name: "resource.submit"}>;
export type ResourcePhase = "accepted" | "downloading" | "ready" | "queued" | "sending" | "synchronized" | "executing" | "complete" | "failed" | "unknown" | "cancelled";
export type ResourceEvent = {protocol: typeof resourceProtocol; name: "resource.event"; request_id: string;
  feed_id?: string; args: { pc_device_id: string; submission_id?: string; revision: number;
    phase: ResourcePhase; code?: string; request_error?: true; input_message_id?: string; resource_messages?: {resource_group_id: string; message_id: string}[];
    capabilities?: { real_feed: true; types: number[]; max_items: number; max_bytes: number; max_command_bytes: number }}};
