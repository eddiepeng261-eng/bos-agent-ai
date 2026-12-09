import { z } from 'zod';
import { DIAGNOSTICS_LIMITS, DIAGNOSTICS_NAMES, validateEvent, type DiagnosticsEvent } from './diagnostics';

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/);
const integer = z.number().int().nonnegative().safe();
const issue = z.enum(['missing', 'expired', 'cleared', 'corrupt', 'unsupported', 'unsealed', 'scan_limit']);
export const diagnosticsBootSchema = z.object({
  appBootId: id, openedAt: integer, watermark: integer, sealed: z.boolean(),
  revision: integer, issues: z.array(issue).max(7).readonly(),
}).strict().readonly();
export const sharedDiagnosticsReadSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('failures'), from: integer.optional(), to: integer,
    appBootId: id.optional(), eventSeq: integer.positive().optional(), operationId: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    before: z.object({ at: integer, boot: id, seq: integer }).strict().optional(),
  }).strict().refine(value => value.from === undefined || value.from <= value.to),
  z.object({ action: z.literal('boots') }).strict(),
  z.object({ action: z.literal('sessions'), appBootId: id, watermark: integer,
    afterSessionId: id.optional() }).strict(),
  z.object({ action: z.literal('events'), appBootId: id, watermark: integer,
    sessionId: id.optional(), name: z.enum(DIAGNOSTICS_NAMES).optional(),
    from: integer.optional(), to: integer.optional(), direction: z.enum(['oldest', 'newest']).optional(),
    cursor: z.string().max(4096).optional() }).strict()
    .refine((value) => value.from === undefined || value.to === undefined || value.from <= value.to),
]);
const event = z.custom<DiagnosticsEvent>((value) => {
  try { validateEvent(value); return true; } catch { return false; }
}, 'Invalid diagnostics event');
export const sharedDiagnosticsResultSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('failures'), events: z.array(event).max(50).readonly(),
    before: z.object({ at: integer, boot: id, seq: integer }).strict().optional(),
    issues: z.array(issue).max(7).readonly(),
  }).strict().readonly(),
  z.object({ action: z.literal('boots'), boots: z.array(diagnosticsBootSchema).max(256).readonly() }).strict().readonly(),
  z.object({ action: z.literal('sessions'), appBootId: id, watermark: integer,
    sessionIds: z.array(id).max(100).readonly(), nextSessionId: id.optional() }).strict().readonly(),
  z.object({ action: z.literal('events'), events: z.array(event).max(DIAGNOSTICS_LIMITS.pageEvents).readonly(),
    cursor: z.string().max(4096).optional(), watermark: integer,
    issues: z.array(issue).max(7).readonly(), scannedBytes: integer, encodedBytes: integer }).strict().readonly(),
]);
/** Only opaque persisted diagnostic scopes, never a business session title/path or arbitrary filesystem root. */
export const diagnosticsClearSessionSchema = z.object({
  action: z.literal('clearSession'), sessionId: id, confirmed: z.literal(true),
}).strict().readonly();
export const diagnosticsClearSessionResultSchema = z.object({ ok: z.literal(true) }).strict().readonly();
export type SharedDiagnosticsRead = z.infer<typeof sharedDiagnosticsReadSchema>;
export type SharedDiagnosticsResult = z.infer<typeof sharedDiagnosticsResultSchema>;
export type DiagnosticsBoot = z.infer<typeof diagnosticsBootSchema>;
export type DiagnosticsClearSession = z.infer<typeof diagnosticsClearSessionSchema>;
export type DiagnosticsClearSessionResult = z.infer<typeof diagnosticsClearSessionResultSchema>;
