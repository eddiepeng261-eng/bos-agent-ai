import { z } from "zod";

export const SDK_MESSAGE_READ_CHANNEL = "bosagent:sdk-message-read";
export const sdkReadPositionSchema = z
  .number()
  .int()
  .nonnegative()
  .max(2147483647);
export const sdkReadWindowSchema = z
  .object({
    scope: z.string().min(1).max(32),
    version: z.number().int().nonnegative(),
    tailPosition: sdkReadPositionSchema.nullable(),
  })
  .strict()
  .readonly();
export const sdkMessageReadSchema = z
  .object({
    sessionId: z.string().uuid(),
    window: sdkReadWindowSchema,
    positions: z.array(sdkReadPositionSchema).max(256).readonly(),
    bottom: z.boolean(),
  })
  .strict()
  .readonly();
export const sdkMessageReadResultSchema = z.enum(["read", "positions-read", "stale"]);
export type SdkReadWindow = z.infer<typeof sdkReadWindowSchema>;
export type SdkMessageRead = z.infer<typeof sdkMessageReadSchema>;
export type SdkMessageReadResult = z.infer<typeof sdkMessageReadResultSchema>;
export type ReadSdkMessages = (request: SdkMessageRead) => Promise<SdkMessageReadResult>;
