import { z } from "zod";
import {
  ompModelSelectionSchema,
  type OmpModelSelection,
} from "./omp-connections.js";

export { ompModelSelectionSchema, type OmpModelSelection };

export const doctorAgentBudgetSchema = z.object({
  maxRequests: z.number().int().min(1).max(20),
  maxInputBytes: z.number().int().min(1024).max(10 * 1024 * 1024), // 1 KiB to 10 MiB
  deadlineMs: z.number().int().min(5_000).max(15 * 60_000), // 5s to 15m
}).strict().readonly();
export type DoctorAgentBudget = z.infer<typeof doctorAgentBudgetSchema>;

export const DEFAULT_DOCTOR_AGENT_BUDGET: DoctorAgentBudget = Object.freeze({
  maxRequests: 5,
  maxInputBytes: 2 * 1024 * 1024, // 2 MiB
  deadlineMs: 3 * 60 * 1000, // 3 minutes
});

export const doctorAgentPayerChoiceSchema = z.enum(["personal", "approved_team"]);
export type DoctorAgentPayerChoice = z.infer<typeof doctorAgentPayerChoiceSchema>;

export const doctorAgentGrantSchema = z.object({
  grantId: z.string().uuid(),
  taskId: z.string().uuid(),
  caseId: z.string().uuid(),
  evidenceId: z.string().uuid(),
  generation: z.number().int().positive(),
  modelSelection: ompModelSelectionSchema,
  recipient: z.string().min(1).max(256),
  payer: doctorAgentPayerChoiceSchema, // User declared cost attribution
  accountDescription: z.string().min(1).max(256), // Resolved account description
  connectionFingerprint: z.string().min(1).max(128), // Frozen target & credential fingerprint
  budget: doctorAgentBudgetSchema,
  preparedAt: z.number().int().positive(),
  authorizedAt: z.number().int().nonnegative(), // 0 when awaiting consent, set upon confirmation
  deadline: z.number().int().nonnegative(), // 0 when awaiting consent, set upon confirmation
}).strict().readonly();
export type DoctorAgentGrant = z.infer<typeof doctorAgentGrantSchema>;

export const doctorAgentUsageSchema = z.object({
  requestsMade: z.number().int().nonnegative(),
  inputBytesSent: z.number().int().nonnegative(),
  estimatedCost: z.string().max(64).nullable(), // null if unknown, NEVER 0 if unknown
  isEstimated: z.boolean(),
  durationMs: z.number().int().nonnegative(),
}).strict().readonly();
export type DoctorAgentUsage = z.infer<typeof doctorAgentUsageSchema>;

export const doctorAgentEvidenceRequestSchema = z.object({
  reason: z.string().min(1).max(2000),
  requestedScope: z.string().max(256).optional(),
  requestedCategories: z.array(z.string().max(64)).max(16).readonly().optional(),
}).strict().readonly();
export type DoctorAgentEvidenceRequest = z.infer<typeof doctorAgentEvidenceRequestSchema>;

export const doctorAgentToolNameSchema = z.enum([
  "doctor_get_evidence_summary",
  "doctor_query_evidence_events",
  "doctor_get_evidence_coverage",
  "doctor_get_evidence_snapshot",
  "doctor_get_evidence_detail",
  "doctor_submit_triage_report",
]);
export type DoctorAgentToolName = z.infer<typeof doctorAgentToolNameSchema>;

export const doctorAgentOperationRecordSchema = z.object({
  callId: z.string().min(1).max(64),
  toolName: doctorAgentToolNameSchema,
  phase: z.enum(["start", "completed", "failed", "cancelled"]),
  resultCode: z.string().min(1).max(64),
  evidenceId: z.string().uuid(),
  observedAt: z.number().int().positive(),
  durationMs: z.number().int().nonnegative().optional(),
}).strict().readonly();
export type DoctorAgentOperationRecord = z.infer<typeof doctorAgentOperationRecordSchema>;

export const doctorAgentOperationLogSchema = z.object({
  records: z.array(doctorAgentOperationRecordSchema).max(64).readonly(),
  truncated: z.boolean(),
  totalOperations: z.number().int().nonnegative(),
}).strict().readonly();
export type DoctorAgentOperationLog = z.infer<typeof doctorAgentOperationLogSchema>;

export const doctorAgentTriageReportSchema = z.object({
  reportId: z.string().uuid(),
  taskId: z.string().uuid(),
  caseId: z.string().uuid(),
  evidenceId: z.string().uuid(),
  generatedAt: z.string().min(1).max(64),
  summary: z.string().min(1).max(10000),
  evidenceRefs: z.array(z.string().max(512)).max(64).readonly(),
  hypotheses: z.array(z.string().max(1000)).max(32).readonly(),
  excluded: z.array(z.string().max(1000)).max(32).readonly(),
  gaps: z.array(z.string().max(1000)).max(32).readonly(),
  nextSteps: z.array(z.string().max(1000)).max(32).readonly(),
  evidenceRequest: doctorAgentEvidenceRequestSchema.nullable(),
  usage: doctorAgentUsageSchema,
  operationLog: doctorAgentOperationLogSchema.optional(),
  redacted: z.boolean(),
}).strict().readonly();
export type DoctorAgentTriageReport = z.infer<typeof doctorAgentTriageReportSchema>;

export const doctorAgentDiskUsageSchema = z.object({
  sessionDirBytes: z.number().int().nonnegative(),
  tempDirBytes: z.number().int().nonnegative(),
  homeDirBytes: z.number().int().nonnegative(),
  totalBytes: z.number().int().nonnegative(),
}).strict().readonly();
export type DoctorAgentDiskUsage = z.infer<typeof doctorAgentDiskUsageSchema>;

export const doctorAgentStatusSchema = z.enum([
  "idle",
  "awaiting_consent",
  "running",
  "awaiting_evidence",
  "completed",
  "failed",
  "cancelled",
]);
export type DoctorAgentStatus = z.infer<typeof doctorAgentStatusSchema>;

export const doctorAgentTaskProjectionSchema = z.object({
  taskId: z.string().uuid().nullable(),
  generation: z.number().int().nonnegative(),
  status: doctorAgentStatusSchema,
  grant: doctorAgentGrantSchema.nullable(),
  triageReport: doctorAgentTriageReportSchema.nullable(),
  error: z.string().max(2000).nullable(),
  unsupportedReason: z.string().max(1000).nullable(),
  diskUsage: doctorAgentDiskUsageSchema.nullable(),
}).strict().readonly();
export type DoctorAgentTaskProjection = z.infer<typeof doctorAgentTaskProjectionSchema>;

export function emptyDoctorAgentTaskProjection(): DoctorAgentTaskProjection {
  return Object.freeze({
    taskId: null,
    generation: 0,
    status: "idle",
    grant: null,
    triageReport: null,
    error: null,
    unsupportedReason: null,
    diskUsage: null,
  });
}
