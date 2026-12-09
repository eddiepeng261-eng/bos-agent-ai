import { z } from "zod";
import { subagentMessagePrefix } from "./sdk-subagent-message";

// A separate, non-sequenced comment leaves existing V1 seals unchanged.
const timingSchema = z.strictObject({
  version: z.literal(1), kind: z.literal("timing"), agent_ref: z.string().uuid(),
  round_id: z.string().uuid(), run_ref: z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/),
  record_id: z.string().uuid(), seal_record_id: z.string().uuid(),
  elapsed_ms: z.number().int().min(0).max(2_147_483_647),
});
export function encodeSubagentTiming(value: z.infer<typeof timingSchema>): string {
  return subagentMessagePrefix + JSON.stringify(timingSchema.parse(value));
}
export function parseSubagentTiming(text: string) {
  if (!text.startsWith(subagentMessagePrefix) || text.length > 100_000) return null;
  try {
    const result = timingSchema.safeParse(JSON.parse(text.slice(subagentMessagePrefix.length)));
    return result.success ? result.data : null;
  } catch { return null; }
}
