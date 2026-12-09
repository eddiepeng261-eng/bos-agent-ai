import { captureDiagnosticErrorChain, classifyDiagnosticFailure, isDiagnosticCancellation } from './diagnostics-failure.js';
import { diagnosticFailureReferenceSchema, type DiagnosticFailureReference } from './application-errors.js';
import { parseUserFacingError } from './user-error.js';
import type { ApplicationFailureReport } from './application-diagnostics.js';

export function failureReference(error: unknown): DiagnosticFailureReference | undefined {
  try {
    const known = parseUserFacingError(error)?.diagnostic;
    if (known) return known;
    if (error && typeof error === 'object' && 'diagnostic' in error) {
      const parsed = diagnosticFailureReferenceSchema.safeParse(error.diagnostic);
      if (parsed.success) return parsed.data;
    }
  } catch { /* Error properties may themselves throw. */ }
  return undefined;
}
export function localFailureReport(error: unknown, origin: ApplicationFailureReport['origin']): ApplicationFailureReport {
  try { return { origin, ...classifyDiagnosticFailure(error), errorChain: captureDiagnosticErrorChain(error),
    cancelled: parseUserFacingError(error)?.kind === 'cancelled' || isDiagnosticCancellation(error) }; }
  catch { return { origin, reasonCode: 'unknown', errorChain: [], cancelled: false }; }
}
