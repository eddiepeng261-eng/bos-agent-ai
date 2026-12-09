import { z } from "zod";
import type { CuaComputerParams } from "./cua-computer";

export type CuaBatchCheckpoint = { afterStep: number; text: string } | { afterStep: number; conditions: CuaCondition[] };

/** Validate checkpoint structure before approval or any target-dependent work. */
export function cuaSequenceChecks(input: CuaComputerParams): { checks?: CuaBatchCheckpoint[]; expectNew?: CuaNewTextCondition; error?: string } {
  if (input.action !== "act_sequence") return {};
  const { gestures, checkpoints } = input;
  const expectNew = gestures.at(-1)?.expectNew;
  if (gestures.slice(0, -1).some(gesture => gesture.expectNew))
    return { error: "expectNew is a check on the final gesture only." };
  if (gestures.some(gesture => (gesture.expect && gesture.expectText !== undefined) || (gesture.waitFor && gesture.waitForText !== undefined)))
    return { error: "Use expect OR expectText, and waitFor OR waitForText on each gesture, not both." };
  const inline = gestures.flatMap((gesture, index): CuaBatchCheckpoint[] =>
    gesture.expect ? [{ afterStep: index + 1, conditions: gesture.expect }] :
    gesture.expectText !== undefined ? [{ afterStep: index + 1, text: gesture.expectText }] : []);
  if (inline.length && checkpoints) return { error: "Use inline expect/expectText OR legacy checkpoints, not both." };
  const checks = checkpoints ?? (inline.length || expectNew ? inline : undefined);
  if (!checks) return gestures.some(gesture => gesture.waitForText || gesture.waitFor)
    ? { error: "waitFor/waitForText requires a checked sequence with a final expect/expectText." } : {};
  const outside = checks.find(check => check.afterStep > gestures.length);
  if (outside) return { error: `Checkpoint afterStep ${outside.afterStep} is outside the gesture range 1..${gestures.length}.` };
  if (checks.some((check, index) => index > 0 && check.afterStep <= checks[index - 1]!.afterStep))
    return { error: "Checkpoint positions must be strictly increasing, with no duplicate afterStep values." };
  if (expectNew && checks.at(-1)?.afterStep === gestures.length)
    return { error: "Use expectNew as the only check on the final gesture. Earlier checks may still use expect." };
  if (!expectNew && checks.at(-1)?.afterStep !== gestures.length)
    return { error: `The last checkpoint must have afterStep ${gestures.length} (the total gesture count); received ${checks.at(-1)?.afterStep}. Attach a check for the result of the final gesture or split the batch.` };
  return { checks, ...(expectNew && { expectNew }) };
}

/** Native 0.44 checks are bounded by these per-predicate and whole-call limits. */
export const CUA_CONDITION_LIMITS = Object.freeze({
  checksPerStep: 4,
  timeoutMs: 10_000,
  waitMs: 5_000,
  expectMs: 2_000,
  batchMs: 60_000,
});
export const cuaExpectedTextSchema = z.string().trim().min(1).max(200);
const common = {
  timeoutMs: z.number().int().min(0).max(CUA_CONDITION_LIMITS.timeoutMs).optional(),
};
const nonemptyValue = z.string().trim().min(1).max(2_000);
const elementCondition = z.object({
  label: z.string().trim().min(1).max(300),
  role: z.string().trim().min(1).max(80).optional(),
  value: nonemptyValue.describe("Nonempty value. The Driver ignores leading and trailing whitespace.").optional(),
  valueContains: nonemptyValue.optional(),
  enabled: z.boolean().optional(),
  selected: z.boolean().optional(),
  ...common,
}).strict();

/** No app/window/nth/native fields: every predicate inherits Main's exact window. */
export const cuaConditionSchema = z.union([
  z.object({ text: cuaExpectedTextSchema, ...common }).strict(),
  elementCondition,
]);
export type CuaCondition = z.infer<typeof cuaConditionSchema>;
const cuaNewTextConditionSchema = z.object({
  text: cuaExpectedTextSchema,
  role: z.string().trim().min(1).max(80),
  ...common,
}).strict();
export type CuaNewTextCondition = z.infer<typeof cuaNewTextConditionSchema>;

export const cuaSequenceChecksShape = {
  expect: z.array(cuaConditionSchema).min(1).max(CUA_CONDITION_LIMITS.checksPerStep)
    .describe("All conditions must hold after THIS gesture. Include a check on the final gesture. timeoutMs defaults to 2000; maximum 10000. Do not also use expectText on this gesture or legacy checkpoints.").optional(),
  expectNew: cuaNewTextConditionSchema
    .describe("Final gesture only. Verify an increased count of matching AX rows for the exact text and observed role in the same window. Use the result role, not an editable field. Do not combine with another final check.").optional(),
  waitFor: cuaConditionSchema
    .describe("Condition before this gesture, default 5000 ms, maximum 10000. A later click may use a new control with a matching label and role, this waitFor, and a final checkpoint. No cross-window lookup.").optional(),
  expectText: cuaExpectedTextSchema.describe("Legacy single text check after THIS gesture; include a final check. Do not combine with expect on the same gesture.").optional(),
  waitForText: cuaExpectedTextSchema.describe("Legacy 2000 ms text wait before this gesture. Use waitFor for longer or structured conditions; do not combine both.").optional(),
};
