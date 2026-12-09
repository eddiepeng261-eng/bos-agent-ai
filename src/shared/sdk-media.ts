import { z } from "zod";
import { attachmentPreviewSchema } from "./attachments";
export const sdkMediaSchema = z.object({messageId: z.string().min(1).max(200), position: z.number().int(),
  deliveredFile: z.object({path: z.string().min(1).max(4096), sha256: z.string().regex(/^[a-f0-9]{64}$/)}).strict().optional(),
  type: z.union([z.literal(1), z.literal(4), z.literal(5)]), size: z.number().int().nonnegative().optional(), name: z.string().max(240)}).strict();
export type SdkMedia = z.infer<typeof sdkMediaSchema>;
export const sdkMediaRequestSchema = z.object({sessionId: z.string().uuid(), media: sdkMediaSchema,
  action: z.enum(["thumbnail", "preview", "document", "reveal", "download"])}).strict();
export type SdkMediaRequest = z.infer<typeof sdkMediaRequestSchema>;
export const sdkMediaResultSchema = z.object({name: z.string(), dataUrl: z.string().optional(), document: attachmentPreviewSchema.optional(), revealed: z.boolean().optional(), saved: z.boolean().optional()}).strict();
export type SdkMediaResult = z.infer<typeof sdkMediaResultSchema>;
export const SDK_MEDIA_CHANNEL = "bosagent:sdk-media";
