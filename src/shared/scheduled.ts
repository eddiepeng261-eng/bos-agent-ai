import { z } from "zod";
import { notificationPolicySchema } from "./notifications";
import { scheduleRuleSchema } from "./schedule-rules";
import {
  scheduledMisfirePolicySchema,
  scheduledProjectRefSchema,
  scheduledTaskModeSchema,
  scheduledTaskOriginSchema,
} from "./scheduled-model";
export { scheduleRuleSchema } from "./schedule-rules";
export type { ScheduleRule } from "./schedule-rules";
export * from "./scheduled-model";
export {
  scheduledTaskV2Schema as scheduledTaskSchema,
  scheduledRunV2Schema as scheduledRunSchema,
  scheduledSnapshotV2Schema as scheduledSnapshotSchema,
  scheduledTaskResultV2Schema as scheduledTaskResultSchema,
} from "./scheduled-model";
export type {
  ScheduledTaskV2 as ScheduledTask,
  ScheduledRunV2 as ScheduledRun,
  ScheduledSnapshotV2 as ScheduledSnapshot,
  ScheduledTaskResultV2 as ScheduledTaskResult,
} from "./scheduled-model";

const id = z.string().uuid();
/** Replayed write commands return the first result instead of applying twice (PRD A4). */
const requestId = z.string().min(1).max(200).optional();
const draftFields = {
  name: z.string(),
  prompt: z.string(),
  schedule: scheduleRuleSchema,
  project: scheduledProjectRefSchema.nullable().optional(),
  enabled: z.boolean().optional(),
  notificationPolicy: notificationPolicySchema.optional(),
  misfirePolicy: scheduledMisfirePolicySchema.optional(),
  endsAt: z.string().datetime().nullable().optional(),
  stopCondition: z.string().max(1000).nullable().optional(),
  sourceSessionId: id.nullable().optional(),
  mode: scheduledTaskModeSchema.optional(),
};
export const scheduledTaskCommandSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list") }).strict(),
  z
    .object({
      action: z.literal("create"),
      requestId,
      ...draftFields,
      /** Chat draft card this task came from; optional for every other entry. */
      origin: scheduledTaskOriginSchema.optional(),
    })
    .strict(),
  z.object({ action: z.literal("preview"), ...draftFields }).strict(),
  z
    .object({
      action: z.literal("update"),
      taskId: id,
      expectedVersion: z.number().int().min(1),
      requestId,
      ...draftFields,
    })
    .strict(),
  z
    .object({
      action: z.literal("setEnabled"),
      taskId: id,
      enabled: z.boolean(),
      expectedVersion: z.number().int().min(1).optional(),
      requestId,
    })
    .strict(),
  z.object({ action: z.literal("runNow"), taskId: id, requestId }).strict(),
  z.object({ action: z.literal("stopRun"), taskId: id, runId: id }).strict(),
  z
    .object({
      action: z.literal("retryRun"),
      taskId: id,
      runId: id,
      requestId,
    })
    .strict(),
  z.object({ action: z.literal("delete"), taskId: id, expectedVersion: z.number().int().min(1).optional(), requestId }).strict(),
  z
    .object({ action: z.literal("undoDelete"), deleteId: id, requestId })
    .strict(),
]);
export type ScheduledTaskCommand = z.infer<typeof scheduledTaskCommandSchema>;
export type ScheduledRunReport = Readonly<{
  cursor: string | null;
  done: boolean | null;
  note: string | null;
}>;

/** Local renderer error; no custom Error fields cross Electron serialization. */
export class ScheduledTaskOperationError extends Error {
  constructor(readonly detail: import("./schedule-rules").ScheduledError) {
    super(detail.code);
    this.name = "ScheduledTaskOperationError";
  }
}
