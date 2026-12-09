import { z } from "zod";

const id = z.string().uuid();
const timestamp = z.string().datetime();
const localTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export const scheduleRuleV1Schema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("once"), at: timestamp }).strict(),
  z
    .object({
      type: z.literal("interval"),
      everyMinutes: z.number().int().min(1).max(10_080),
    })
    .strict(),
  z
    .object({
      type: z.literal("daily"),
      localTime,
      timeZone: z.string().min(1).max(100),
    })
    .strict(),
  z
    .object({
      type: z.literal("weekly"),
      weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7),
      localTime,
      timeZone: z.string().min(1).max(100),
    })
    .strict(),
]);
export type ScheduleRuleV1 = z.infer<typeof scheduleRuleV1Schema>;

export const scheduledTaskV1Schema = z
  .object({
    id,
    name: z.string().min(1).max(120),
    prompt: z.string().min(1).max(20_000),
    sourceSessionId: id,
    cwd: z.string().min(1).max(4096),
    schedule: scheduleRuleV1Schema,
    enabled: z.boolean(),
    createdAt: timestamp,
    updatedAt: timestamp,
    nextRunAt: timestamp.nullable(),
    lastRunAt: timestamp.nullable(),
    lastRunStatus: z
      .enum(["succeeded", "failed", "skipped", "interrupted"])
      .nullable(),
  })
  .strict();
export type ScheduledTaskV1 = z.infer<typeof scheduledTaskV1Schema>;

export const scheduledRunV1Schema = z
  .object({
    id,
    taskId: id,
    scheduledFor: timestamp,
    sessionId: id.nullable(),
    status: z.enum([
      "running",
      "succeeded",
      "failed",
      "skipped",
      "interrupted",
    ]),
    startedAt: timestamp.nullable(),
    endedAt: timestamp.nullable(),
    error: z.string().max(4000).nullable(),
    output: z.string().max(8000).nullable(),
  })
  .strict();
export type ScheduledRunV1 = z.infer<typeof scheduledRunV1Schema>;

export const scheduledSnapshotV1Schema = z
  .object({
    version: z.literal(1),
    tasks: z.array(scheduledTaskV1Schema),
    runs: z.array(scheduledRunV1Schema).max(500),
  })
  .strict();
export type ScheduledSnapshotV1 = z.infer<typeof scheduledSnapshotV1Schema>;
