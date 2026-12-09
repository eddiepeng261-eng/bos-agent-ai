import { z } from "zod";

// Persist reply state in SDK message ext, outside the user-visible body.
// Legacy text records remain readable for histories written before metadata.
const replyStatusSchema = z
  .object({
    protocol: z.literal("bosagent.reply-status.v1"),
    status: z.literal("stopped"),
    thinking: z.string(),
    text: z.string().optional(),
  })
  .strict();

export function stoppedReplyMetadata(thinking: string, text: string, beforeExecution?: boolean) {
  return {
    bosagent: replyStatusSchema.parse({
      protocol: "bosagent.reply-status.v1",
      status: "stopped",
      thinking,
      text,
    }),
    ...(beforeExecution ? { bosagent_stop_stage: "before_execution" } : {}),
  };
}

export function failedReplyMetadata() {
  return {
    bosagent: {
      protocol: "bosagent.reply-failure.v1",
      status: "failed",
    },
  };
}

const metadataSchema = z.object({ bosagent: replyStatusSchema, bosagent_stop_stage: z.unknown().optional() });

type ReplyStatus = z.infer<typeof replyStatusSchema> & { stoppedBeforeExecution?: true };

export function parseReplyStatus(text: string, ext?: unknown): ReplyStatus | null {
  const metadata = metadataSchema.safeParse(ext);
  if (metadata.success) return {
    ...metadata.data.bosagent,
    ...(metadata.data.bosagent_stop_stage === "before_execution" ? { stoppedBeforeExecution: true } : {}),
  };
  try {
    const result = replyStatusSchema.safeParse(JSON.parse(text));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}
