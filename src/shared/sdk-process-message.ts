import { z } from "zod";

export const processMessagePrefix = "BOSAGENT_PROCESS_V1\n";
const id = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_.:-]+$/);
const base = {
  version: z.literal(1),
  turn_id: id,
  run_ref: id,
  record_id: id,
  seq: z.number().int().min(1).max(2_147_483_647),
  response_id: id.optional(),
};
export const processStateSchema = z.enum([
  "processing",
  "waiting_model",
  "thinking",
  "tool_calling",
  "waiting_user",
  "responding",
  "completed",
  "stopped",
  "failed",
  "interrupted",
  "unknown",
]);
export const processMessageSchema = z
  .discriminatedUnion("kind", [
    z.strictObject({
      ...base,
      kind: z.literal("state"),
      state: processStateSchema,
    }),
    z.strictObject({
      ...base,
      kind: z.literal("thinking"),
      part_id: id,
      part_index: z.number().int().min(0).max(1_000_000),
      delta: z.string().min(1).max(20_000),
    }),
    z.strictObject({
      ...base,
      kind: z.literal("thinking_end"),
      part_id: id,
      part_index: z.number().int().min(0).max(1_000_000),
    }),
    z.strictObject({
      ...base,
      kind: z.literal("tool"),
      tool_call_id: id,
      phase: z.enum(["start", "end", "error"]),
      name: id.optional(),
      summary: z.string().min(1).refine((text) => text.length <= 2000).optional(),
    }),
    z.strictObject({
      ...base,
      kind: z.literal("tool_detail"),
      tool_call_id: id,
      field: z.enum(["args", "output"]),
      chunk_index: z.number().int().min(0).max(1000),
      chunk_count: z.number().int().min(1).max(1001),
      text: z.string().min(1).max(8000),
    }),
    z.strictObject({
      ...base,
      kind: z.literal("turn_end"),
      outcome: z.enum([
        "completed",
        "stopped",
        "failed",
        "interrupted",
        "unknown",
      ]),
      last_seq: z.number().int().min(1).max(2_147_483_647),
    }),
  ])
  .refine(
    (record) => (record.kind !== "turn_end" || record.last_seq === record.seq) &&
      (record.kind !== "tool_detail" || record.chunk_index < record.chunk_count),
  );

export type SdkProcessMessage = z.infer<typeof processMessageSchema>;

export function encodeProcessMessage(record: SdkProcessMessage): string {
  const json = JSON.stringify(processMessageSchema.parse(record));
  // The SDK promotes text containing HTML tags to a different message type.
  return (
    processMessagePrefix +
    json.replace(/</g, "\\u003c").replace(/>/g, "\\u003e")
  );
}

export function parseProcessMessage(text: string): SdkProcessMessage | null {
  if (!text.startsWith(processMessagePrefix) || text.length > 100_000)
    return null;
  try {
    const parsed = processMessageSchema.safeParse(
      JSON.parse(text.slice(processMessagePrefix.length)),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
