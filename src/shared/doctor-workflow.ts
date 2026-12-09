import { diagnosticFailureReferenceSchema, type DiagnosticFailureReference } from "./application-errors.js";
import { z } from 'zod';
import { EVIDENCE_MAX_DETAIL_BYTES } from './diagnostics-evidence.js';

export const DOCTOR_WORKFLOW_LIMITS = {
  packageBytes: 384 * 1024 * 1024, attachmentBytes: 20 * 1024 * 1024,
  attachmentsBytes: 100 * 1024 * 1024, attachments: 8, detailBytes: EVIDENCE_MAX_DETAIL_BYTES,
} as const;
const id = z.string().uuid();
const revision = z.number().int().nonnegative();
export const doctorDetailCategorySchema = z.enum(['user_messages', 'assistant_messages', 'tool_arguments', 'tool_results']);
export type DoctorDetailCategory = z.infer<typeof doctorDetailCategorySchema>;
export const doctorDetailGrantSchema = z.object({
  sessionIds: z.array(id).min(1).max(4).readonly(),
  from: z.number().int().nonnegative(), to: z.number().int().nonnegative(),
  categories: z.array(doctorDetailCategorySchema).min(1).max(4).readonly(),
}).strict().refine(value => value.from <= value.to && value.to - value.from <= 7 * 86400_000, 'invalid time range').readonly();
export type DoctorDetailGrant = z.infer<typeof doctorDetailGrantSchema>;
export const doctorWorkflowErrorSchema = z.enum([
  'invalid', 'conflict', 'missing', 'busy', 'capacity', 'attachment_capacity', 'unavailable',
  'unsupported', 'unauthorized', 'expired', 'cancelled', 'upload_failed', 'upload_unknown', 'upload_unavailable',
]);
export type DoctorWorkflowErrorCode = z.infer<typeof doctorWorkflowErrorSchema>;
export class DoctorWorkflowError extends Error {
  constructor(readonly code: DoctorWorkflowErrorCode, readonly diagnostic?: DiagnosticFailureReference, options?: ErrorOptions) { super(code, options); this.name = 'DoctorWorkflowError'; }
}
export const doctorAttachmentSchema = z.object({
  id, name: z.string().min(1).max(200), mediaType: z.string().regex(/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/).max(100),
  bytes: z.number().int().positive().max(DOCTOR_WORKFLOW_LIMITS.attachmentBytes),
}).strict().readonly();
export type DoctorAttachment = z.infer<typeof doctorAttachmentSchema>;
export const doctorBundlePreviewSchema = z.object({
  previewId: id, caseId: id, evidenceId: id, parentEvidenceId: id,
  authorizationRevision: revision, createdAt: z.number().int().nonnegative(),
  files: z.array(z.object({ path: z.string().max(200), bytes: z.number().int().nonnegative(), sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict().readonly()).max(128).readonly(),
  totalBytes: z.number().int().nonnegative().max(DOCTOR_WORKFLOW_LIMITS.packageBytes),
  issues: z.array(z.string().max(120)).max(128).readonly(),
  includeNote: z.boolean(), includeTriage: z.boolean(), includesSessionHistory: z.boolean().optional(), attachments: z.array(id).max(8).readonly(),
  detailGrant: doctorDetailGrantSchema.nullable(),
}).strict().readonly();
export type DoctorBundlePreview = z.infer<typeof doctorBundlePreviewSchema>;
export const doctorWorkflowSnapshotSchema = z.object({
  revision, status: z.enum(['idle', 'preparing', 'preview', 'saving', 'saved', 'uploading', 'uploaded', 'cancelled', 'failed']),
  caseId: id.nullable(), preview: doctorBundlePreviewSchema.nullable(),
  attachments: z.array(doctorAttachmentSchema).max(8).readonly(),
  savedPath: z.string().max(4096).nullable(), error: doctorWorkflowErrorSchema.nullable(),
}).strict().readonly();
export type DoctorWorkflowSnapshot = z.infer<typeof doctorWorkflowSnapshotSchema>;
export function emptyDoctorWorkflowSnapshot(): DoctorWorkflowSnapshot {
  return { revision: 0, status: 'idle', caseId: null, preview: null, attachments: [], savedPath: null, error: null };
}
const expected = { expectedRevision: revision };
const binary = z.custom<Uint8Array>(value => value instanceof Uint8Array && value.byteLength > 0 && value.byteLength <= DOCTOR_WORKFLOW_LIMITS.attachmentBytes);
export const doctorWorkflowCommandSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('prepare'), ...expected, caseId: id, includeNote: z.boolean(), includeTriage: z.boolean(), includesSessionHistory: z.boolean().optional(), attachmentIds: z.array(id).max(8).readonly(), detailGrant: doctorDetailGrantSchema.nullable() }).strict(),
  z.object({ action: z.literal('save'), ...expected, previewId: id, acceptPartial: z.boolean() }).strict(),
  z.object({ action: z.literal('cancel'), ...expected }).strict(),
  z.object({ action: z.literal('chooseAttachments'), ...expected, caseId: id }).strict(),
  z.object({ action: z.literal('addAttachment'), ...expected, caseId: id, bytes: binary, name: z.string().min(1).max(200) }).strict(),
  z.object({ action: z.literal('removeAttachment'), ...expected, attachmentId: id }).strict(),
  z.object({ action: z.literal('reveal'), ...expected }).strict(),
]);
export type DoctorWorkflowCommand = z.infer<typeof doctorWorkflowCommandSchema>;
export const doctorWorkflowReadSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('snapshot') }).strict(),
  z.object({ action: z.literal('preview'), previewId: id, authorizationRevision: revision }).strict(),
  z.object({ action: z.literal('attachment'), caseId: id, attachmentId: id }).strict(),
]);
export type DoctorWorkflowRead = z.infer<typeof doctorWorkflowReadSchema>;
export const doctorWorkflowReadResultSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('snapshot'), snapshot: doctorWorkflowSnapshotSchema }).strict(),
  z.object({ type: z.literal('preview'), previewId: id, summary: z.string().max(256 * 1024), note: z.string().max(8000).nullable(), details: z.string().max(100 * 1024).nullable(), triage: z.string().max(256 * 1024).nullable() }).strict(),
  z.object({ type: z.literal('attachment'), attachmentId: id, dataUrl: z.string().max(28 * 1024 * 1024) }).strict(),
  z.object({ type: z.literal('unavailable'), code: doctorWorkflowErrorSchema, diagnostic: diagnosticFailureReferenceSchema.optional() }).strict(),
]);
export type DoctorWorkflowReadResult = z.infer<typeof doctorWorkflowReadResultSchema>;
export const doctorWorkflowCommandResultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), snapshot: doctorWorkflowSnapshotSchema }).strict(),
  z.object({ ok: z.literal(false), code: doctorWorkflowErrorSchema, diagnostic: diagnosticFailureReferenceSchema.optional() }).strict(),
]);
export type DoctorWorkflowCommandResult = z.infer<typeof doctorWorkflowCommandResultSchema>;
