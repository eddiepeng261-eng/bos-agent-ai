import type { DoctorCase } from '../../shared/doctor.js';
import type { EvidenceScope } from '../../shared/diagnostics-evidence.js';

export function doctorFaultTime(item: DoctorCase): number {
  return item.target.kind === 'application' && item.target.failure ? item.target.failure.observedAt : item.createdAt;
}
export function doctorEvidenceScope(item: DoctorCase): EvidenceScope {
  return { kind: item.target.kind, eventScope: 'application', appBootId: item.evidence.appBootId,
    ...(item.target.kind === 'application' && item.target.failure ? { failure: item.target.failure } : {}),
    ...(item.evidence.sessionRef ? { sessionRef: item.evidence.sessionRef } : {}), watermark: item.evidence.watermark,
    ...(item.evidence.objects ? { objects: item.evidence.objects } : {}) };
}

/** Keep the requested fault in both capacity windows without sampling days of unrelated later activity. */
export function diagnosticTimeWindow(capturedAt: number, faultAt = capturedAt, hours: 48 | 24 = 48) {
  return { from: Math.max(0, faultAt - hours * 3600_000), to: Math.min(capturedAt, faultAt + 5 * 60_000) };
}
