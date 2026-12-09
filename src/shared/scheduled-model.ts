import { z } from "zod";
import { notificationPolicySchema } from "./notifications";
import { scheduledReadQuerySchema } from "./scheduled-read-query";
import {
  scheduleRuleSchema,
  previewSchedule,
  type ScheduledError,
} from "./schedule-rules";
export type {
  ScheduleRule,
  ScheduledError,
  ScheduledField,
  ScheduledPreview,
} from "./schedule-rules";

const id = z.string().uuid();
const timestamp = z.string().datetime();
/** Blank means "no condition", so a cleared editor field never stores an empty goal. */
const stopConditionField = z
  .string()
  .trim()
  .max(1000)
  .nullable()
  .transform((value) => value || null);
/** Why a plan stopped for good, as opposed to being paused by the user. */
export const scheduledEndedReasonSchema = z.enum(["stop_condition"]);
export type ScheduledEndedReason = z.infer<typeof scheduledEndedReasonSchema>;
export const scheduledProjectRefSchema = z.discriminatedUnion("kind", [
  z
    .object({ kind: z.literal("named"), projectId: z.string().min(1).max(64) })
    .strict(),
  z
    .object({ kind: z.literal("directory"), cwd: z.string().min(1).max(4096) })
    .strict(),
]);
export type ScheduledProjectRef = z.infer<typeof scheduledProjectRefSchema>;
/** Follow-up runs continue the source conversation; independent runs start fresh. */
export const scheduledTaskModeSchema = z.enum(["independent", "followUp"]);
export type ScheduledTaskMode = z.infer<typeof scheduledTaskModeSchema>;
/**
 * What a plan should do with a due point it could not run on time. The model
 * picks one when it creates the task; an unclear case falls back to no catch-up
 * (optimization spec 8.3).
 */
export const scheduledMisfirePolicySchema = z.enum([
  "reminder",
  "onceCheck",
  "recurringCheck",
  "followUp",
  "sideEffect",
]);
export type ScheduledMisfirePolicy = z.infer<
  typeof scheduledMisfirePolicySchema
>;
/**
 * The Chat draft card that produced a task. The card reads the saved task back
 * instead of keeping a second local "created" flag.
 */
export const scheduledTaskOriginSchema = z
  .object({
    chatSessionId: id,
    toolCallId: z.string().min(1).max(200),
  })
  .strict();
export type ScheduledTaskOrigin = z.infer<typeof scheduledTaskOriginSchema>;
export type ScheduledDraftSeed = {
  draft: ScheduledChatDraft & Pick<ScheduledTaskDraft, "endsAt">;
  /** Only drafts from a Chat card carry a Chat origin. */
  origin: ScheduledTaskOrigin | null;
};
export const scheduledProjectOptionSchema = z
  .object({
    ref: scheduledProjectRefSchema,
    cwd: z.string().min(1).max(4096),
    name: z.string().min(1).max(4096),
    available: z.boolean(),
  })
  .strict();
export type ScheduledProjectOption = z.infer<
  typeof scheduledProjectOptionSchema
>;
export const scheduledErrorSchema = z
  .object({
    code: z.enum([
      "validation_failed",
      "project_unavailable",
      "task_running",
      "task_limit",
      "run_unavailable",
      "delete_expired",
      "storage_failed",
      "permission_denied",
      "request_conflict",
      "request_cancelled",
      "not_found",
      "operation_failed",
    ]),
    fields: z
      .object({
        name: z.string().optional(),
        prompt: z.string().optional(),
        project: z.string().optional(),
        schedule: z.string().optional(),
        mode: z.string().optional(),
        endsAt: z.string().optional(),
        stopCondition: z.string().optional(),
      })
      .strict(),
  })
  .strict();
export const scheduledPreviewSchema = z
  .object({
    nextRunAt: timestamp.nullable(),
    error: scheduledErrorSchema.nullable(),
  })
  .strict();
export const scheduledOperationSchema = z
  .object({
    action: z.string(),
    taskId: id.optional(),
    deleteId: id.optional(),
    preview: scheduledPreviewSchema.optional(),
    error: scheduledErrorSchema.optional(),
  })
  .strict();
export type ScheduledOperation = z.infer<typeof scheduledOperationSchema>;
/** Stable acknowledgement for one idempotent write command (PRD A4). */
export const scheduledCommandRecordSchema = z
  .object({
    requestId: z.string().min(1).max(200),
    action: z.string().min(1).max(40),
    taskId: id.optional(),
    deleteId: id.optional(),
    expectedVersion: z.number().int().min(1).optional(),
    paramsHash: z.string().regex(/^[a-f0-9]{64}$/),
    operation: scheduledOperationSchema,
    createdAt: timestamp,
  })
  .strict();
export type ScheduledCommandRecord = z.infer<
  typeof scheduledCommandRecordSchema
>;
export const scheduledTaskDraftSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    prompt: z.string().trim().min(1).max(20_000),
    project: scheduledProjectRefSchema.nullable(),
    schedule: scheduleRuleSchema,
    enabled: z.boolean(),
    notificationPolicy: notificationPolicySchema.default("all"),
    misfirePolicy: scheduledMisfirePolicySchema.optional(),
    endsAt: timestamp.nullable().optional(),
    /** A successful run reporting `done` ends future scheduling. */
    stopCondition: stopConditionField.optional(),
    sourceSessionId: id.nullable().optional(),
    mode: scheduledTaskModeSchema.optional(),
  })
  .strict();
export type ScheduledTaskDraft = z.infer<typeof scheduledTaskDraftSchema>;
/** Chat may only propose a draft; the user confirms it in Work. */
export const scheduledChatDraftSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    prompt: z.string().trim().min(1).max(20_000),
    schedule: scheduleRuleSchema,
    enabled: z.boolean().default(true),
    notificationPolicy: notificationPolicySchema.default("all"),
    stopCondition: stopConditionField.optional(),
  })
  .strict();
export type ScheduledChatDraft = z.infer<typeof scheduledChatDraftSchema>;
export const scheduledToolParamsSchema = scheduledTaskDraftSchema
  .pick({
    name: true,
    prompt: true,
    schedule: true,
    enabled: true,
    stopCondition: true,
  })
  .extend({
    enabled: z.boolean().default(true),
    mode: scheduledTaskModeSchema.optional(),
    misfirePolicy: scheduledMisfirePolicySchema.optional(),
    endsAt: timestamp.nullable().optional(),
    readQuery: scheduledReadQuerySchema.optional(),
  })
  .strict();
export type ScheduledToolParams = z.infer<typeof scheduledToolParamsSchema>;

/** Accept provider calls that serialize the nested schedule object as JSON text. */
export function normalizeScheduledToolParamsInput(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const params = { ...(raw as Record<string, unknown>) };
  if (typeof params.schedule === "string" && params.schedule.length <= 4096) {
    try {
      params.schedule = JSON.parse(params.schedule);
    } catch {
      // Keep the original value so the shared schema rejects it as schedule-invalid.
    }
  }
  return params;
}

export const scheduledToolSummarySchema = scheduledToolParamsSchema
  .extend({
    taskId: id,
    projectName: z.string().min(1).max(4096),
    nextRunAt: timestamp.nullable(),
  })
  .strict();
export type ScheduledToolSummary = z.infer<typeof scheduledToolSummarySchema>;
export const scheduledToolCommitSchema = z
  .object({
    sourceSessionId: id,
    toolCallId: z.string().min(1).max(200),
    paramsHash: z.string().regex(/^[a-f0-9]{64}$/),
    taskId: id,
    summary: scheduledToolSummarySchema,
    readBinding: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  })
  .strict();
export type ScheduledToolCommit = z.infer<typeof scheduledToolCommitSchema>;
export const scheduledToolProvenanceSchema = scheduledToolCommitSchema.omit({
  taskId: true,
});
export type ScheduledToolProvenance = z.infer<
  typeof scheduledToolProvenanceSchema
>;
/**
 * What the last successful run observed, used to tell "nothing changed" from
 * "something did". It is a record of observation, not a notification dedupe key:
 * the notification decision reads it, it does not store delivery state (PRD C3).
 */
export const scheduledCheckpointSchema = z
  .object({
    /** Result-text fallback; null when the model only reported a cursor. */
    digest: z.string().regex(/^[a-f0-9]{64}$/).nullable().default(null),
    /** Business position reported by the model; free text, host never parses it. */
    cursor: z.string().min(1).max(200).nullable().default(null),
    runId: id.nullable(),
    updatedAt: timestamp,
  })
  .strict();
export type ScheduledCheckpoint = z.infer<typeof scheduledCheckpointSchema>;
/** Pinned model or the session default; P0 only offers the default. */
export const scheduledModelPolicySchema = z.enum(["followDefault"]);
export type ScheduledModelPolicy = z.infer<typeof scheduledModelPolicySchema>;
export const scheduledTaskV2Schema = z
  .object({
    id,
    /** Bumped on every configuration edit; stale edits are rejected (PRD A5). */
    version: z.number().int().min(1).default(1),
    name: z.string().min(1).max(120),
    prompt: z.string().min(1).max(20_000),
    mode: scheduledTaskModeSchema.default("independent"),
    sourceSessionId: id.nullable(),
    /**
     * Legacy: follow-up runs now continue `sourceSessionId` itself, so a task
     * never owns a conversation. Retained so older snapshots still parse.
     */
    conversationId: id.nullable().default(null),
    /** Legacy one-shot excerpt; follow-up runs read the live conversation. */
    followUpContext: z.string().max(8000).nullable().default(null),
    cwd: z.string().min(1).max(4096),
    project: scheduledProjectRefSchema.nullable(),
    projectRepairRequired: z.boolean(),
    /** Present when a Chat draft card created this task; reconciled on the card. */
    origin: scheduledTaskOriginSchema.nullable().default(null),
    createdByTool: scheduledToolProvenanceSchema.nullable(),
    schedule: scheduleRuleSchema,
    enabled: z.boolean(),
    notificationPolicy: notificationPolicySchema.default("failuresOnly"),
    misfirePolicy: scheduledMisfirePolicySchema.default("sideEffect"),
    /** After this instant the plan stops scheduling itself (spec 8.5). */
    endsAt: timestamp.nullable().default(null),
    /** Goal the model judges; only a successful `done` report ends the plan. */
    stopCondition: stopConditionField.default(null),
    /** `stop_condition` once that goal was met; null until then. */
    endedReason: scheduledEndedReasonSchema.nullable().default(null),
    /** Last observed result; null until a run succeeded (PRD C3). */
    checkpoint: scheduledCheckpointSchema.nullable().default(null),
    /** Installation that created the plan; null on tasks from older builds. */
    pcId: z.string().min(1).max(64).nullable().default(null),
    modelPolicy: scheduledModelPolicySchema.default("followDefault"),
    /** Why a plan paused itself, when the reason is not the last run. */
    pausedReason: z.string().max(60).nullable().default(null),
    createdAt: timestamp,
    updatedAt: timestamp,
    nextRunAt: timestamp.nullable(),
    lastRunAt: timestamp.nullable(),
    lastRunStatus: z
      .enum([
        "succeeded",
        "failed",
        "skipped",
        "interrupted",
        "stopped",
        "unknown",
      ])
      .nullable(),
    consecutiveFailures: z.number().int().min(0).default(0),
  })
  .strict();
export type ScheduledTaskV2 = z.infer<typeof scheduledTaskV2Schema>;
/** A run's progress and outcome, in the order the PRD lists them (section 9). */
export const scheduledRunStatusSchema = z.enum([
  "queued",
  "running",
  "waiting",
  "stopping",
  "succeeded",
  "failed",
  "skipped",
  "interrupted",
  "stopped",
  "unknown",
]);
export type ScheduledRunStatus = z.infer<typeof scheduledRunStatusSchema>;
export const scheduledRunV2Schema = z
  .object({
    id,
    taskId: id,
    scheduledFor: timestamp,
    sessionId: id.nullable(),
    status: scheduledRunStatusSchema,
    startedAt: timestamp.nullable(),
    endedAt: timestamp.nullable(),
    error: z.string().max(4000).nullable(),
    /** Stable reason for grouping and retry decisions; `error` keeps the text. */
    errorCode: z.string().max(60).nullable().default(null),
    output: z.string().max(8000).nullable(),
    trigger: z.enum(["scheduled", "manual", "retry", "unknown"]),
    retryOfRunId: id.nullable(),
    outputTruncated: z.boolean().nullable(),
    /** Configuration this run started with; a later edit must not rewrite it. */
    taskVersion: z.number().int().min(1).nullable().default(null),
    /** The due point this run answers; null for manual runs. */
    occurrenceId: z.string().max(200).nullable().default(null),
    /** Business position this run observed; checkpoint aggregation reads it. */
    cursor: z.string().min(1).max(200).nullable().default(null),
  })
  .strict();
export type ScheduledRunV2 = z.infer<typeof scheduledRunV2Schema>;
/**
 * One due point of a plan. A run answers "what happened"; this answers "did this
 * due point become a run, and if not, why" (PRD B1, optimization spec 8.1).
 */
export const scheduledOccurrenceSchema = z
  .object({
    /** `taskId:scheduledFor`, so re-evaluating a due point stays idempotent. */
    id: z.string().min(1).max(200),
    taskId: id,
    /** The configuration this due point ran against. */
    taskVersion: z.number().int().min(1),
    scheduledFor: timestamp,
    disposition: z.enum([
      "pending",
      "started",
      "skipped",
      "expired",
      "cancelled",
    ]),
    runId: id.nullable(),
    reason: z.string().max(200).nullable(),
    createdAt: timestamp,
    updatedAt: timestamp,
  })
  .strict();
export type ScheduledOccurrence = z.infer<typeof scheduledOccurrenceSchema>;
export const scheduledTaskViewSchema = scheduledTaskV2Schema
  .extend({
    projectName: z.string(),
    projectUnavailable: z.boolean(),
    activeRunId: id.nullable(),
    stopping: z.boolean(),
  })
  .strict();
export type ScheduledTaskView = z.infer<typeof scheduledTaskViewSchema>;
export const scheduledDeletionSchema = z
  .object({
    id,
    task: scheduledTaskV2Schema,
    runs: z.array(scheduledRunV2Schema),
    expiresAt: timestamp,
    restored: z.boolean(),
  })
  .strict();
export const scheduledSnapshotV2Schema = z
  .object({
    version: z.literal(2),
    tasks: z.array(scheduledTaskV2Schema),
    runs: z.array(scheduledRunV2Schema).max(500),
    /**
     * Due points outlive the runs they may never produce. Snapshots written
     * before this field existed simply have none.
     */
    occurrences: z.array(scheduledOccurrenceSchema).max(500).optional(),
    deletions: z.array(scheduledDeletionSchema),
    toolCommits: z.array(scheduledToolCommitSchema).max(4096),
    commands: z.array(scheduledCommandRecordSchema).max(500).default([]),
  })
  .strict()
  .refine(
    (value) =>
      value.runs.length +
        value.deletions.reduce(
          (sum, deletion) => sum + deletion.runs.length,
          0,
        ) <=
      500,
    "Run budget exceeded",
  );
export type ScheduledSnapshotV2 = z.infer<typeof scheduledSnapshotV2Schema>;
export const scheduledTaskResultV2Schema = z
  .object({
    tasks: z.array(scheduledTaskViewSchema),
    runs: z.array(scheduledRunV2Schema),
    projects: z.array(scheduledProjectOptionSchema),
    undoableDeletes: z.array(
      z.object({ id, taskName: z.string(), expiresAt: timestamp }).strict(),
    ),
    operation: scheduledOperationSchema.optional(),
  })
  .strict();
export type ScheduledTaskResultV2 = z.infer<typeof scheduledTaskResultV2Schema>;

export function validateScheduledDraft(
  input: unknown,
  nowMs: number,
): ScheduledError | null {
  const parsed = scheduledTaskDraftSchema.safeParse(input);
  const fields: ScheduledError["fields"] = {};
  if (!parsed.success)
    for (const issue of parsed.error.issues) {
      const field = issue.path[0];
      if (
        field !== "name" &&
        field !== "prompt" &&
        field !== "project" &&
        field !== "schedule" &&
        field !== "stopCondition"
      )
        continue;
      fields[field] =
        field === "name" || field === "prompt" || field === "stopCondition"
          ? issue.code === "too_small"
            ? "required"
            : issue.code === "too_big"
              ? "too_long"
              : "invalid"
          : "invalid";
    }
  const raw =
    input && typeof input === "object" && "schedule" in input
      ? input.schedule
      : undefined;
  const scheduleError = previewSchedule(raw, nowMs).error;
  if (scheduleError) fields.schedule = scheduleError.fields.schedule;
  const mode =
    input && typeof input === "object" && "mode" in input
      ? (input as { mode?: unknown }).mode
      : undefined;
  const sourceSessionId =
    input && typeof input === "object" && "sourceSessionId" in input
      ? (input as { sourceSessionId?: unknown }).sourceSessionId
      : undefined;
  if (mode === "followUp" && !sourceSessionId)
    fields.mode = "follow_up_requires_source";
  const endsAt =
    input && typeof input === "object" && "endsAt" in input
      ? (input as { endsAt?: unknown }).endsAt
      : undefined;
  // An end date that already passed would stop the plan the moment it is saved.
  if (typeof endsAt === "string" && Date.parse(endsAt) <= nowMs)
    fields.endsAt = "past_time";
  if (Object.keys(fields).length) return { code: "validation_failed", fields };
  return parsed.success ? null : { code: "validation_failed", fields: {} };
}
