import { z } from "zod";

const inputRef = z.string().regex(/^[a-f0-9]{64}$/).optional();
const rendererFields = z.object({
  stage: z.literal("renderer"),
  status: z.enum(["starting", "running", "waiting_input", "retrying", "compacting", "stopping", "failed", "stopped", "settled", "idle"]),
  inputSource: z.enum(["preview", "delivered", "history", "missing", "unknown"]),
  inputMounted: z.boolean(),
  activity: z.enum(["none", "after_input", "before_input", "without_input", "unknown"]),
}).strict();

export const phoneTurnSchema = z.discriminatedUnion("stage", [
  z.object({ stage: z.literal("sdk_receipt"), outcome: z.enum(["confirmed", "unconfirmed"]), inputRef }).strict(),
  z.object({
    stage: z.literal("workspace"), inputRef,
    sdkWindow: z.enum(["unknown", "present", "absent"]),
    projected: z.enum(["present", "absent", "unavailable"]),
    activeParent: z.enum(["input", "other", "none"]),
  }).strict(),
  rendererFields,
]);
export type PhoneTurnFields = z.infer<typeof phoneTurnSchema>;

export const rendererPhoneTurnSchema = rendererFields.extend({
  sessionId: z.string().uuid(),
  requestId: z.string().uuid(),
  generation: z.number().int().nonnegative().safe(),
});
export type RendererPhoneTurn = z.infer<typeof rendererPhoneTurnSchema>;
