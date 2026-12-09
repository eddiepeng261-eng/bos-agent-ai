import {z} from "zod";

/** Display copy of an accepted Main lifecycle fact. No execution identity is replaced. */
export const liveAgentActivitySchema = z.strictObject({
  taskCallId: z.string().min(1).max(200),
  recordId: z.string().uuid(),
  kind: z.enum(["started", "finished"]),
  outcome: z.enum(["completed", "failed", "stopped", "interrupted", "unknown"]).optional(),
});
