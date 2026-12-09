import { z } from 'zod';
import { DIAGNOSTIC_FAILURE_REASONS } from './diagnostics-failure.js';
import { validateEvent, type DiagnosticsEvent } from './diagnostics.js';
import { containsDiagnosticCredential } from './diagnostics-content.js';

const ref = z.string().regex(/^[a-f0-9]{64}$/);
const timestamp = z.number().int().nonnegative();
const issue = z.string().regex(/^[a-z][a-z0-9_]{0,79}$/);
const modelIdentifier = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/)
  .refine(value => !containsDiagnosticCredential(value) && !value.includes('://') && !value.includes('..') && !value.startsWith('/'));
const failure = z.object({
  observedAt: timestamp,
  reasonCode: z.enum(DIAGNOSTIC_FAILURE_REASONS),
  httpStatus: z.number().int().min(100).max(599).optional(),
}).strict();
const event = z.custom<DiagnosticsEvent>(value => { try { validateEvent(value); return true; } catch { return false; } });

/** Supplemental evidence is sampled independently, never merged into the original boot/watermark. */
export const doctorDiagnosticContextSchema = z.object({
  schemaVersion: z.literal(1), sampledAt: timestamp, from: timestamp, to: timestamp,
  native: z.object({
    sessions: z.array(z.object({
      sessionRef: ref, nativeSessionRef: ref.optional(), provider: modelIdentifier.optional(), model: modelIdentifier.optional(),
      lastMessageAt: timestamp.optional(),
      messageCounts: z.object({ user: z.number().int().nonnegative(), assistant: z.number().int().nonnegative(), toolResult: z.number().int().nonnegative() }).strict(),
      failures: z.array(failure.extend({ entryRef: ref.optional(), boundary: z.enum(['model', 'tool']), provider: modelIdentifier.optional(), model: modelIdentifier.optional() }).strict()).max(32).readonly(),
      issues: z.array(issue).max(24).readonly(),
    }).strict()).max(4).readonly(),
    issues: z.array(issue).max(24).readonly(),
  }).strict(),
  logs: z.object({ records: z.array(failure).max(32).readonly(), issues: z.array(issue).max(24).readonly() }).strict(),
  history: z.object({
    boots: z.array(z.object({
      appBootId: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/), openedAt: timestamp,
      watermark: z.number().int().nonnegative(), issues: z.array(issue).max(24).readonly(),
      events: z.array(event).max(200).readonly(),
    }).strict()).max(2).readonly(),
    issues: z.array(issue).max(24).readonly(),
  }).strict(),
}).strict().superRefine((context, check) => {
  if (context.from > context.to || context.to > context.sampledAt) check.addIssue({ code: 'custom', message: 'Invalid diagnostic context time boundary' });
  for (const session of context.native.sessions) {
    if (session.failures.some(item => item.observedAt < context.from || item.observedAt > context.to) ||
        (session.lastMessageAt !== undefined && (session.lastMessageAt < context.from || session.lastMessageAt > context.to)))
      check.addIssue({ code: 'custom', message: 'Native evidence exceeds context time boundary' });
  }
  if (context.logs.records.some(item => item.observedAt < context.from || item.observedAt > context.to))
    check.addIssue({ code: 'custom', message: 'Log evidence exceeds context time boundary' });
  for (const boot of context.history.boots) {
    if (boot.events.some(item => item.appBootId !== boot.appBootId || item.eventSeq > boot.watermark || item.observedAt < context.from || item.observedAt > context.to))
      check.addIssue({ code: 'custom', message: 'Historical evidence exceeds declared scope' });
  }
});
export type DoctorDiagnosticContext = z.infer<typeof doctorDiagnosticContextSchema>;
export function diagnosticModelIdentifier(value: unknown): string | undefined {
  const parsed = modelIdentifier.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}
