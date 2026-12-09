import { isDiagnosticFailureEvent } from "./diagnostic-failure-events.js";
import type { DiagnosticsEvent } from "./diagnostics.js";
import { z } from 'zod';

/** A content-free pointer, independent of the lifetime of a business session. */
export const diagnosticFailureReferenceSchema = z.object({
  appBootId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/),
  operationId: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  eventSeq: z.number().int().positive().safe().optional(),
  observedAt: z.number().int().nonnegative().safe(),
  recorded: z.boolean(),
}).strict().refine(value => value.operationId !== undefined || value.eventSeq !== undefined).readonly();
export type DiagnosticFailureReference = z.infer<typeof diagnosticFailureReferenceSchema>;

export const failureStages = ['ipc', 'ipc_result', 'renderer', 'preload', 'prepareExpert', 'selectionFor', 'preflightCredentials',
  'flushRuntimeEvents', 'projection.begin', 'authorizePrompt', 'resumeSession', 'prepareInput', 'beforePrompt',
  'beforeDispatch', 'host.prompt', 'afterAccepted', 'stopSession', 'unknown'] as const;

export function matchesDiagnosticFailure(event: DiagnosticsEvent, reference: DiagnosticFailureReference): boolean {
  return isDiagnosticFailureEvent(event) && event.appBootId === reference.appBootId && (reference.eventSeq !== undefined
    ? event.eventSeq === reference.eventSeq : event.scope.hostOperationId === reference.operationId);
}
