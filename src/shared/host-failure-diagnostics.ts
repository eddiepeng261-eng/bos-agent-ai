import { z } from "zod";
import { DIAGNOSTIC_ERROR_CODES, DIAGNOSTIC_ERROR_NAMES, DIAGNOSTIC_FAILURE_REASONS } from './diagnostics-failure.js';
import { failureStages } from './application-errors.js';
import { IPC_CHANNELS, HEALTH_CHECK_CHANNEL } from './channels.js';

export const REPLY_SYNC_FAILURE_REASONS = [
  "sync_content_conflict", "sync_process", "sync_reply", "sync_setup",
] as const;
export type ReplySyncFailureReason = typeof REPLY_SYNC_FAILURE_REASONS[number];

export const REPLY_SYNC_FAILURE_STAGES = [
  "host", "session", "eligibility", "subscribe", "resources", "observe", "drain", "reply_send", "process_send", "activity_send", "flush",
] as const;
export type ReplySyncFailureStage = typeof REPLY_SYNC_FAILURE_STAGES[number];

const count = z.number().int().nonnegative().safe();
const reference = z.string().regex(/^[a-f0-9]{64}$/);
export const replySyncAttemptSchema = z.object({
  step: z.enum(["batch_queue", "batch_encode", "parent_receipt", "stream_write",
    "process_binding", "anchor_send", "anchor_receipt", "thread_create", "thread_response",
    "process_record_send", "activity_send", "reply_send"]),
  result: z.enum(["exception", "queue_full", "sdk_false", "sdk_empty", "invalid_response",
    "binding_changed", "feed_changed", "parent_changed", "receipt_timeout", "receipt_unavailable"]).optional(),
  elapsedMs: count,
  batchIndex: count.optional(),
  batchRecords: count.optional(),
  queuedBatches: count.optional(),
  recordIndex: count.optional(),
  recordsWritten: count.optional(),
  recordBytes: count.optional(),
  processRecord: z.enum(["state", "thinking", "thinking_end", "tool", "tool_detail",
    "turn_end", "position", "response", "batch"]).optional(),
  kind: z.enum(["process", "activity", "response", "final", "terminal_notice"]).optional(),
}).strict().readonly();
export type ReplySyncAttempt = z.infer<typeof replySyncAttemptSchema>;

export const replySyncTerminalSchema = z.object({
  turnRef: reference,
  outcome: z.enum(["sdk_accepted", "send_failed", "not_attempted"]),
  phoneDelivery: z.literal("unconfirmed"),
}).strict().readonly();
export type ReplySyncTerminalFields = z.infer<typeof replySyncTerminalSchema>;

export const hostFailureSchema = z.object({
  operationId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/).optional(),
  boundary: z.enum(["ipc", "renderer", "preload", "session_start", "projection", "cleanup", "sdk_initialize", "sdk_release", "sdk_projects", "sdk_device_settings", "browser_cleanup", "computer_control", "doctor_upload", "resource_prepare", "sdk_delivery"]),
  outcome: z.enum(["failed", "cancelled", "outcome_unknown"]),
  reasonCode: z.enum(["not_started", "busy", "aborted", "crash", "image_decode_failed", "image_decode_timeout", ...DIAGNOSTIC_FAILURE_REASONS, ...REPLY_SYNC_FAILURE_REASONS]),
  stage: z.enum(failureStages).optional(),
  channel: z.enum([...Object.values(IPC_CHANNELS), HEALTH_CHECK_CHANNEL, 'other']).optional(),
  requestRef: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  httpStatus: z.number().int().min(400).max(599).optional(),
  errorChain: z.array(z.object({ name: z.enum(DIAGNOSTIC_ERROR_NAMES).optional(), code: z.enum(DIAGNOSTIC_ERROR_CODES).optional() }).strict()).max(5).readonly().optional(),
  syncStage: z.enum(REPLY_SYNC_FAILURE_STAGES).optional(),
  errorReason: z.enum(DIAGNOSTIC_FAILURE_REASONS).optional(),
  turnRef: reference.optional(),
  syncGeneration: count.optional(),
  syncAttempt: replySyncAttemptSchema.optional(),
  syncFeedRef: reference.optional(),
}).strict().readonly();
export type HostFailureFields = z.infer<typeof hostFailureSchema>;
