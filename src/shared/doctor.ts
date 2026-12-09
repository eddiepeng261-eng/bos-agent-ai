import { z } from "zod";
import { diagnosticFailureReferenceSchema, type DiagnosticFailureReference } from './application-errors.js';
import { validateEvent, validateFilter, type DiagnosticsEvent, type DiagnosticsName } from "./diagnostics";

export const DOCTOR_LIMITS = { cases: 32, noteCharacters: 2000, stateBytes: 1024 * 1024 } as const;
export const doctorObjectSourceSchema = z.object({
  kind: z.enum(["entries", "messages", "tool", "run"]),
  source: z.enum(["history", "live"]),
  references: z.array(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/)).min(1).max(32).readonly(),
  diagnosticRefs: z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(32).readonly().optional(),
}).strict().readonly();
export type DoctorObjectSource = z.infer<typeof doctorObjectSourceSchema>;
export const doctorObjectEvidenceSchema = z.object({
  kind: z.enum(["entries", "messages", "tool", "run"]), source: z.enum(["history", "live"]),
  references: z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(32).readonly(),
  confirmed: z.boolean(),
}).strict().readonly();
export type DoctorObjectEvidence = z.infer<typeof doctorObjectEvidenceSchema>;
export const doctorTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("application"), failure: diagnosticFailureReferenceSchema.optional() }).strict().readonly(),
  z.object({ kind: z.literal("session"), sessionId: z.string().uuid(), objects: z.array(doctorObjectSourceSchema).max(8).readonly().optional(), sourceLimited: z.literal(true).optional() }).strict().readonly(),
]);
export type DoctorTarget = z.infer<typeof doctorTargetSchema>;
export const doctorIssueSchema = z.enum([
  "missing", "expired", "cleared", "corrupt", "unsupported", "unsealed", "scan_limit",
  "not_recorded", "unavailable", "writer_unavailable", "capacity", "pending",
  "host_not_covered", "renderer_not_covered", "native_history_not_read", "previous_boots_not_included", "object_identity_unconfirmed",
]);
export type DoctorIssue = z.infer<typeof doctorIssueSchema>;
export const doctorCaseSchema = z.object({
  id: z.string().uuid(), revision: z.number().int().positive(), evidenceId: z.string().uuid(),
  createdAt: z.number().int().nonnegative(), target: doctorTargetSchema,
  note: z.string().max(DOCTOR_LIMITS.noteCharacters),
  evidence: z.object({
    appBootId: z.string().min(1).max(64), watermark: z.number().int().nonnegative().nullable(),
    sessionRef: z.string().min(1).max(64).nullable(),
    buildRef: z.string().min(1).max(64), runtimeRef: z.string().max(64).nullable(),
    status: z.enum(["partial", "unavailable"]), issues: z.array(doctorIssueSchema).max(32).readonly(),
    objects: z.array(doctorObjectEvidenceSchema).max(8).readonly().optional(),
  }).strict().readonly(),
}).strict().readonly();
export type DoctorCase = z.infer<typeof doctorCaseSchema>;
export const doctorSnapshotSchema = z.object({
  revision: z.number().int().nonnegative(), capturing: z.boolean(),
  currentCaseId: z.string().uuid().nullable(), cases: z.array(doctorCaseSchema).max(DOCTOR_LIMITS.cases).readonly(),
}).strict().readonly();
export type DoctorSnapshot = z.infer<typeof doctorSnapshotSchema>;
export function emptyDoctorSnapshot(): DoctorSnapshot {
  return { revision: 0, capturing: false, currentCaseId: null, cases: [] };
}
export const doctorCommandSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("capture"), requestId: z.string().uuid(), expectedRevision: z.number().int().nonnegative(), target: doctorTargetSchema, note: z.string().max(DOCTOR_LIMITS.noteCharacters) }).strict(),
  z.object({ action: z.literal("select"), expectedRevision: z.number().int().nonnegative(), caseId: z.string().uuid() }).strict(),
  z.object({ action: z.literal("annotate"), expectedRevision: z.number().int().nonnegative(), caseId: z.string().uuid(), note: z.string().max(DOCTOR_LIMITS.noteCharacters) }).strict(),
]);
export type DoctorCommand = z.infer<typeof doctorCommandSchema>;
const nameSchema = z.custom<DiagnosticsName>((value: unknown) => {
  try { validateFilter({ appBootId: "validation", authorizationRevision: 0, name: value }); return value !== undefined; } catch { return false; }
});
export const doctorReadSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("snapshot") }).strict(),
  z.object({ action: z.literal("archive"), cursor: z.string().regex(/^\d{16}_[a-f0-9-]{36}\.json$/).optional() }).strict(),
  z.object({ action: z.literal("events"), caseId: z.string().uuid(), application: z.boolean().optional(), name: nameSchema.optional(), from: z.number().int().nonnegative().optional(), to: z.number().int().nonnegative().optional(), direction: z.enum(["oldest", "newest"]).optional(), cursor: z.string().max(4096).optional() }).strict(),
]);
export type DoctorRead = z.infer<typeof doctorReadSchema>;
export const doctorErrorCodeSchema = z.enum(["invalid", "conflict", "missing", "busy", "capacity", "storage_capacity", "unavailable", "sensitive_note"]);
export type DoctorErrorCode = z.infer<typeof doctorErrorCodeSchema>;
export class DoctorOperationError extends Error {
  constructor(readonly code: DoctorErrorCode, readonly diagnostic?: DiagnosticFailureReference, options?: ErrorOptions) { super(code, options); this.name = "DoctorOperationError"; }
}
export const doctorCommandResultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), snapshot: doctorSnapshotSchema }).strict(),
  z.object({ ok: z.literal(false), code: doctorErrorCodeSchema, diagnostic: diagnosticFailureReferenceSchema.optional() }).strict(),
]);
export type DoctorCommandResult = z.infer<typeof doctorCommandResultSchema>;
const eventSchema = z.custom<DiagnosticsEvent>((value: unknown) => { try { validateEvent(value); return true; } catch { return false; } });
const pageSchema = z.object({
  events: z.array(eventSchema).max(100).readonly(), cursor: z.string().max(4096).optional(),
  watermark: z.number().int().nonnegative(), issues: z.array(doctorIssueSchema).max(32).readonly(),
  scannedBytes: z.number().int().nonnegative(), encodedBytes: z.number().int().nonnegative(),
}).strict().readonly();
export const doctorReadResultSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("snapshot"), snapshot: doctorSnapshotSchema }).strict(),
  z.object({ type: z.literal("archive"), cases: z.array(doctorCaseSchema).max(DOCTOR_LIMITS.cases).readonly(), nextCursor: z.string().max(80).optional() }).strict(),
  z.object({ type: z.literal("events"), page: pageSchema }).strict(),
  z.object({ type: z.literal("unavailable"), issue: doctorIssueSchema }).strict(),
]);
export type DoctorReadResult = Readonly<z.infer<typeof doctorReadResultSchema>>;
