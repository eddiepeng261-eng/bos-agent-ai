import type { DiagnosticsEvent } from './diagnostics.js';

export const diagnosticFailureOutcomes = ['failed', 'rejected', 'native_rejected', 'process_lost', 'timeout', 'unavailable', 'invalid', 'outcome_unknown', 'not_accepted'] as const;

/** The journal and exported investigation use the same observed failure definition. */
export function isDiagnosticFailureEvent(event: DiagnosticsEvent): boolean {
  const fields = event.fields as unknown as Record<string, unknown>;
  return (diagnosticFailureOutcomes as readonly string[]).includes(String(fields.outcome)) ||
    (event.name === 'host.startup' && fields.phase === 'failed') ||
    (event.name === 'gateway.request' && typeof fields.httpStatus === 'number' && fields.httpStatus >= 400);
}
