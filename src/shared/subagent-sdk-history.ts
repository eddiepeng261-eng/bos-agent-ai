import { z } from "zod";
import { sdkSubagentMessageSchema } from "./sdk-subagent-message";

const id = z.string().regex(/^[1-9]\d{0,63}$/);
const messageRef = z.string().min(1).max(200);
const text = z.string().max(200_000);
/** One captured part keeps at most 300k characters of thinking. */
const longText = z.string().max(300_000);
/** Tool text follows the writer's per-round 2MB buffer, not the prose bound. */
const detailText = z.string().max(2_000_000);
const index = z.number().int().min(0).max(1_000_000);
const outcome = z.enum(["completed", "stopped", "failed", "interrupted", "unknown"]);

export const sdkSubagentEntryLocatorSchema = z.strictObject({
  messageId: messageRef,
  position: z.number().int(),
  recordId: messageRef,
  threadId: id.optional(),
  /** Process-local presentation association, present only while the root run is active. */
  liveTaskId: z.string().min(1).max(200).optional(),
  /** Verified main-turn activity; never derive this from the current child state. */
  activity: z.discriminatedUnion("kind", [
    z.strictObject({kind: z.literal("started"), recordId: z.string().uuid(), eventIndex: z.number().int().positive()}),
    z.strictObject({kind: z.literal("finished"), recordId: z.string().uuid(), eventIndex: z.number().int().positive(), outcome}),
  ]).optional(),
  /** Display copy of the entry record; the detail read re-verifies the round. */
  title: z.string().max(180).optional(),
  role: z.string().max(120).optional(),
  agentName: z.string().min(1).max(200).optional(),
});
export type SdkSubagentEntryLocator = z.infer<typeof sdkSubagentEntryLocatorSchema>;

/** Main rechecks root and Thread ownership before reading the locator. */
export const readSubagentSdkRoundSchema = z
  .object({
    action: z.literal("readSdkRound"),
    sessionId: z.string().uuid(),
    entry: sdkSubagentEntryLocatorSchema,
    before: z
      .object({ threadId: id, messageId: messageRef, position: z.number().int() })
      .strict()
      .optional(),
  })
  .strict();
export type ReadSubagentSdkRound = z.infer<typeof readSubagentSdkRoundSchema>;

export const subagentSdkRoundBodySchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("messages"),
    messages: z.array(z.strictObject({id: messageRef, text, isMe: z.boolean()})).max(32),
    unsupported: z.number().int().min(0).max(32),
    anchor: z.strictObject({threadId: id, messageId: messageRef, position: z.number().int()}).optional(),
    hasMoreBefore: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal("page"),
    complete: z.boolean(),
    records: z.array(sdkSubagentMessageSchema.refine(value => value.kind !== "entry")).max(2048),
    outcome: outcome.nullable(),
    elapsedMs: z.number().int().min(0).max(2_147_483_647).optional(),
    answers: z.array(z.strictObject({ responseId: messageRef, text: longText })).max(2048),
    thinking: z
      .array(
        z.strictObject({
          partId: messageRef,
          partIndex: index,
          text: longText,
          ended: z.boolean(),
        }),
      )
      .max(2048),
    tools: z
      .array(
        z.strictObject({
          id: messageRef,
          name: z.string().nullable(),
          phase: z.enum(["start", "end", "error"]),
          args: detailText.nullable(),
          output: detailText.nullable(),
        }),
      )
      .max(2048),
    result: z.strictObject({ text, truncated: z.boolean() }).optional(),
    timeline: z
      .array(z.strictObject({ kind: z.enum(["thinking", "tool", "answer"]), id: messageRef }))
      .max(2048)
      .optional(),
    anchor: z
      .strictObject({ threadId: id, messageId: messageRef, position: z.number().int() })
      .optional(),
    /** Capture-level reason from the sealing record; other gaps stay unstated. */
    incompleteReason: z
      .enum(["buffer_overflow", "source_identity_missing", "source_boundary_unknown", "detail_truncated"])
      .nullable()
      .optional(),
    hasMoreBefore: z.boolean(),
  }),
  z.strictObject({ kind: z.literal("empty") }),
  z.strictObject({ kind: z.literal("waiting") }),
  z.strictObject({ kind: z.literal("unavailable") }),
]);
export type SubagentSdkRoundBody = z.infer<typeof subagentSdkRoundBodySchema>;
