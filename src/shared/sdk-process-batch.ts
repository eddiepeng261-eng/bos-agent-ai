import { z } from "zod";
import { processMessageSchema, type SdkProcessMessage } from "./sdk-process-message";
import { responseMessageSchema } from "./sdk-response-message";

export const processBatchPrefix = "BOSAGENT_PROCESS_BATCH_V1\n";
const id = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/);
const outcome = z.enum(["completed", "failed", "stopped", "interrupted", "unknown"]);
// Bound projection fan-out, not text size. Reject the whole payload on overflow;
// never truncate a step. V1 source/chunk limits remain independently enforced.
const maxRecords = 32_768;
const stepSchema = z.strictObject({
  index: z.number().int().safe().nonnegative(),
  outcome,
  records: z.array(processMessageSchema).max(maxRecords),
  response: responseMessageSchema.optional(),
}).superRefine((step, ctx) => {
  const invalid = (message: string) => ctx.addIssue({ code: "custom", message });
  if (step.response) {
    if (step.records.length || step.response.part_index !== step.index)
      invalid("A response step must have no records and must match its index");
    return;
  }
  const first = step.records[0];
  if (!first) { invalid("A step must contain records or a response"); return; }
  if (first.kind === "thinking") {
    const last = step.records.at(-1)!;
    if (last.kind !== "thinking_end" || step.records.some((record, index) =>
      (record.kind !== "thinking" && record.kind !== "thinking_end") ||
      record.part_id !== first.part_id || record.part_index !== first.part_index ||
      (record.kind === "thinking_end" && index !== step.records.length - 1) ||
      (record.kind === "thinking" && record.delta.length > 8000)))
      invalid("A thinking step must contain one chunked block and its end");
  } else if (first.kind === "tool" && first.phase === "start") {
    let terminal = false;
    let adjacentSeq = first.seq;
    for (const record of step.records.slice(1)) {
      if (record.kind === "tool" && record.tool_call_id === first.tool_call_id && record.phase !== "start" && !terminal) {
        terminal = true;
        adjacentSeq = record.seq;
        if (step.outcome === "completed" && record.phase === "error") invalid("A failed tool is not completed");
      } else if (record.kind !== "tool_detail" || record.tool_call_id !== first.tool_call_id || record.seq !== adjacentSeq) {
        invalid("A tool step must contain one call and adjacent detail chunks");
      }
    }
    // A stopped/interrupted call may never have produced an end event. Preserve
    // that fact instead of requiring a fabricated successful terminal record.
    if (!terminal && step.outcome === "completed") invalid("A completed tool requires an end");
  } else invalid("Only a thinking block or tool call belongs in a record step");
});

export const processBatchSchema = z.strictObject({
  version: z.literal(1),
  turn_id: id,
  run_ref: id,
  batch_id: id,
  batch_index: z.number().int().safe().positive(),
  steps: z.array(stepSchema).max(256),
  records: z.array(processMessageSchema).max(maxRecords),
}).superRefine((batch, ctx) => {
  const invalid = (message: string) => ctx.addIssue({ code: "custom", message });
  if (!batch.steps.length && !batch.records.length) invalid("An empty batch is not a submission");
  if (batch.records.some(record => record.kind !== "state" && record.kind !== "turn_end"))
    invalid("Only control records belong outside steps");
  let count = batch.records.length;
  const checkIdentity = (record: SdkProcessMessage) => {
    if (record.turn_id !== batch.turn_id || record.run_ref !== batch.run_ref)
      invalid("Record identity does not match the batch");
  };
  for (const record of batch.records) checkIdentity(record);
  for (const step of batch.steps) {
    count += step.records.length;
    for (const record of step.records) checkIdentity(record);
    if (step.response && step.response.turn_id !== batch.turn_id) invalid("Response turn does not match the batch");
  }
  if (count > maxRecords) invalid("Batch record count exceeds the projection budget");
});

export type SdkProcessBatch = z.infer<typeof processBatchSchema>;
export type SdkProcessBatchStep = SdkProcessBatch["steps"][number];

export function encodeProcessBatch(batch: SdkProcessBatch): string {
  return processBatchPrefix + JSON.stringify(processBatchSchema.parse(batch))
    .replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
}

export function parseProcessBatch(text: string): SdkProcessBatch | null {
  if (!text.startsWith(processBatchPrefix)) return null;
  try {
    const parsed = processBatchSchema.safeParse(JSON.parse(text.slice(processBatchPrefix.length)));
    return parsed.success ? parsed.data : null;
  } catch { return null; }
}
