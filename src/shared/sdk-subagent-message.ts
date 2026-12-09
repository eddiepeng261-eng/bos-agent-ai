import { z } from "zod";
import { processStateSchema } from "./sdk-process-message";

export const subagentMessagePrefix = "BOSAGENT_SUBAGENT_V1\n";
const id = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/);
const uuid = z.string().uuid();
const index = z.number().int().min(0).max(1_000_000);
const sequence = z.number().int().min(1).max(2_147_483_647);
const base = {version: z.literal(1), agent_ref: uuid, round_id: uuid, record_id: uuid, run_ref: id};
const comment = {...base, seq: sequence};
const description = {root_task_ref: id, root_message_id: id.optional(), root_turn_ref: id.optional(),
  title: z.string().min(1).max(180), objective: z.string().min(1).max(20_000),
  objective_truncated: z.boolean().optional(), agentName: z.string().min(1).max(200).optional(), role: z.string().max(120)};
const chunk = {chunk_index: z.number().int().min(0).max(1000), chunk_count: z.number().int().min(1).max(1001),
  text: z.string().min(1).max(8000)};
export const sdkSubagentMessageSchema = z.discriminatedUnion("kind", [
  z.strictObject({...base, ...description, kind: z.literal("entry")}),
  z.strictObject({...comment, ...description, kind: z.literal("round_begin")}),
  z.strictObject({...comment, kind: z.literal("answer"), response_id: id, part_index: index, batch_index: index, delta: z.string().min(1).max(20_000)}),
  z.strictObject({...comment, kind: z.literal("state"), state: processStateSchema, response_id: id.optional()}),
  z.strictObject({...comment, kind: z.literal("thinking"), response_id: id.optional(), part_id: id, part_index: index, delta: z.string().min(1).max(20_000)}),
  z.strictObject({...comment, kind: z.literal("thinking_end"), response_id: id.optional(), part_id: id, part_index: index}),
  z.strictObject({...comment, kind: z.literal("tool"), response_id: id.optional(), tool_call_id: id, phase: z.enum(["start", "end", "error"]), name: id.optional(), summary: z.string().min(1).max(2000).optional()}),
  z.strictObject({...comment, kind: z.literal("tool_detail"), response_id: id.optional(), tool_call_id: id, field: z.enum(["args", "output"]), ...chunk}),
  z.strictObject({...comment, kind: z.literal("result_snapshot"), result_revision: sequence, ...chunk, truncated: z.boolean()}),
  z.strictObject({...comment, kind: z.literal("turn_end"), outcome: z.enum(["completed", "stopped", "failed", "interrupted", "unknown"]),
    result_response_id: id.optional(), last_seq: sequence, seal_revision: sequence, capture_complete: z.boolean(),
    incomplete_reason: z.enum(["buffer_overflow", "source_identity_missing", "source_boundary_unknown", "detail_truncated"]).optional(),
    supersedes_record_id: uuid.optional()}),
]).refine(record => {
  if ((record.kind === "tool_detail" || record.kind === "result_snapshot") && record.chunk_index >= record.chunk_count) return false;
  if (record.kind !== "turn_end") return record.kind !== "round_begin" || record.seq === 1;
  return record.last_seq === record.seq && (record.capture_complete ? !record.incomplete_reason : !!record.incomplete_reason) &&
    (record.seal_revision === 1 ? !record.supersedes_record_id : !!record.supersedes_record_id);
});

export type SdkSubagentMessage = z.infer<typeof sdkSubagentMessageSchema>;

export function encodeSubagentMessage(value: SdkSubagentMessage): string {
  const text = subagentMessagePrefix + JSON.stringify(sdkSubagentMessageSchema.parse(value)).replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
  if (text.length > 100_000) throw new Error("Subagent record exceeds SDK message limit");
  return text;
}

/** Parse only after the caller has independently verified the message source. */
export function parseSubagentMessage(text: string): SdkSubagentMessage | null {
  if (!text.startsWith(subagentMessagePrefix) || text.length > 100_000) return null;
  try {
    const value = sdkSubagentMessageSchema.safeParse(JSON.parse(text.slice(subagentMessagePrefix.length)));
    return value.success ? value.data : null;
  } catch { return null; }
}
