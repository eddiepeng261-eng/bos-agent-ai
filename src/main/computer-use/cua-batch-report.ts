import { z } from "zod";
import { CUA_LIMITS } from "../../shared/cua-computer";
import { CUA_CONDITION_LIMITS } from "../../shared/cua-conditions";
import { mapDriverFailure } from "./cua-driver-errors";
import { structuredOf } from "./cua-catalog";

const windowId = z.union([z.string().regex(/^\d+$/), z.bigint(), z.number().int().nonnegative().safe()]);
const stepSchema = z.object({
  index: z.number().int().nonnegative(), ok: z.boolean(), phase: z.string().optional(),
  message: z.unknown().optional(), code: z.unknown().optional(),
  wait_for: z.object({ ok: z.boolean() }).optional(),
  expect: z.array(z.object({ ok: z.boolean() })).max(CUA_CONDITION_LIMITS.checksPerStep).optional(),
  target: z.object({ window: z.object({ pid: z.number().int().positive(), window_id: windowId }) }).optional(),
}).transform(({ message, code, ...step }) => ({ ...step,
  ...(!step.ok ? { failureCode: mapDriverFailure([code, message].filter((value): value is string => typeof value === "string").map(value => value.slice(0, 4096)).join(" ")) } : {}),
}));
const reportSchema = z.object({
  ok: z.boolean(), total: z.number().int().min(1).max(CUA_LIMITS.sequenceSteps),
  executed: z.number().int().min(0).max(CUA_LIMITS.sequenceSteps), failed_step: z.number().int().nonnegative().nullable(),
  steps: z.array(z.unknown()).max(CUA_LIMITS.sequenceSteps),
});

/** Validate rows in order so a malformed suffix cannot erase attributable progress. */
export function parseCuaBatchReport(data: Record<string, unknown>) {
  const parsed = reportSchema.safeParse(structuredOf(data));
  if (!parsed.success) return null;
  const steps: z.infer<typeof stepSchema>[] = [];
  let invalidStep: number | undefined;
  for (const [index, row] of parsed.data.steps.entries()) {
    const step = stepSchema.safeParse(row);
    if (!step.success) { invalidStep = index; break; }
    steps.push(step.data);
  }
  return { ...parsed.data, steps, reportedSteps: parsed.data.steps.length, invalidStep };
}
