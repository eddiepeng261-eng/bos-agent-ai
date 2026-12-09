import { z } from "zod";
import {
  sdkConversationStatus,
  sdkDisplayStatusSchema,
} from "./sdk-conversation-status";

export const sdkRuntimeResultSchema = z
  .object({
    runId: z.string().min(1).max(200),
    executionId: z.string().min(1).max(200).optional(),
    status: sdkDisplayStatusSchema,
    error: z.string().min(1).max(4096).optional(),
  })
  .strict()
  .readonly();
export type SdkRuntimeResult = z.infer<typeof sdkRuntimeResultSchema>;

/** Only the latest SDK result is projected; malformed extensions are not success. */
export function sdkRuntimeResult(ext: unknown): SdkRuntimeResult | undefined {
  const status = sdkConversationStatus(ext);
  if (!status || !ext || typeof ext !== "object" || !("runtime" in ext)) return;
  const runtime = ext.runtime as Record<string, unknown>;
  const error = z
    .object({
      message: z.string().min(1).max(2000),
      detail: z.string().max(2000).optional(),
    })
    .safeParse(runtime.error);
  const parsed = sdkRuntimeResultSchema.safeParse({
    runId: runtime.run_id,
    executionId: runtime.execution_id,
    status,
    ...(status === "failed" && error.success
      ? {
          error: [error.data.message, error.data.detail]
            .filter(Boolean)
            .join("\n"),
        }
      : {}),
  });
  return parsed.success ? parsed.data : undefined;
}
