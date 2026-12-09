import type { DiagnosticFailureReference } from '../../shared/application-errors.js';
import type { DoctorCase } from '../../shared/doctor.js';
import type { SharedDiagnosticsRead, SharedDiagnosticsResult } from '../../shared/diagnostics-ui.js';

/** Resolve a persisted failure, never a current session or a timestamp-only guess. */
export async function resolveDoctorFailureReference(read: (request: SharedDiagnosticsRead) => Promise<SharedDiagnosticsResult>,
  reference: DiagnosticFailureReference): Promise<DoctorCase['evidence'] | null> {
  const result = await read({ action: 'failures', appBootId: reference.appBootId, operationId: reference.operationId, eventSeq: reference.eventSeq,
    from: Math.max(0, reference.observedAt - 5000), to: reference.observedAt + 5000 });
  if (result.action !== 'failures') return null;
  const event = result.events.find(item => reference.eventSeq ? item.eventSeq === reference.eventSeq : item.scope.hostOperationId === reference.operationId);
  if (!event) return null;
  const catalog = await read({ action: 'boots' });
  if (catalog.action !== 'boots') return null;
  const boot = catalog.boots.find(item => item.appBootId === event.appBootId);
  if (!boot) return null;
  return { appBootId: boot.appBootId, watermark: boot.watermark, sessionRef: null,
    buildRef: event.buildRef, runtimeRef: event.runtimeRef, status: 'partial', issues: boot.issues };
}
