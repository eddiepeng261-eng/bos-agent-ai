import { DIAGNOSTICS_LIMITS, DiagnosticsError, validateEvent, type DiagnosticsEvent } from '../../shared/diagnostics.js';
import { isDiagnosticFailureEvent, diagnosticFailureOutcomes } from '../../shared/diagnostic-failure-events.js';
import type { SharedDiagnosticsRead, SharedDiagnosticsResult } from '../../shared/diagnostics-ui.js';
import type { DiagnosticsReadDatabase } from './reader.js';
import { assertStoredEvent, assertStoredBoot } from './persistence.js';

/** One bounded read, newest first, including failures without any session registration. */
export function readApplicationFailures(db: DiagnosticsReadDatabase,
  request: Extract<SharedDiagnosticsRead, { action: 'failures' }>, now: number): Extract<SharedDiagnosticsResult, { action: 'failures' }> {
  // The reader owns the rolling retention cutoff. An explicit range can still request older evidence.
  const cutoff = Math.max(0, now - DIAGNOSTICS_LIMITS.retentionMs);
  const from = request.from ?? cutoff;
  const clauses = ['observed_at>=?', 'observed_at<=?'];
  const params: (string | number)[] = [from, request.to];
  if (request.appBootId) { clauses.push('boot=?'); params.push(request.appBootId); }
  if (request.eventSeq) { clauses.push('seq=?'); params.push(request.eventSeq); }
  if (request.operationId) { clauses.push("json_extract(encoded,'$.scope.hostOperationId')=?"); params.push(request.operationId); }
  if (request.before) { clauses.push('(observed_at,boot,seq)<(?,?,?)'); params.push(request.before.at, request.before.boot, request.before.seq); }
  // Filter only fixed scalar outcomes; validate complete rows before returning them.
  clauses.push(`(json_extract(encoded,'$.fields.outcome') IN (${diagnosticFailureOutcomes.map(() => '?').join(',')}) OR (name='host.startup' AND json_extract(encoded,'$.fields.phase')='failed') OR (name='gateway.request' AND json_extract(encoded,'$.fields.httpStatus')>=400))`);
  params.push(...diagnosticFailureOutcomes);
  const rows = db.prepare(`SELECT boot,seq,encoded,bytes,observed_at,session,name FROM events WHERE ${clauses.join(' AND ')} ORDER BY observed_at DESC,boot DESC,seq DESC LIMIT 51`).all(...params);
  const events: DiagnosticsEvent[] = [];
  for (const row of rows.slice(0, 50)) {
    assertStoredEvent(row);
    if (row.bytes > DIAGNOSTICS_LIMITS.eventBytes || Buffer.byteLength(row.encoded) !== row.bytes) throw new DiagnosticsError('corrupt');
    const event: unknown = JSON.parse(row.encoded); validateEvent(event);
    if (event.appBootId !== (row as typeof row & { boot: string }).boot || event.eventSeq !== row.seq || event.observedAt !== row.observed_at || event.name !== row.name || (event.scope.sessionId ?? null) !== row.session || !isDiagnosticFailureEvent(event)) throw new DiagnosticsError('corrupt');
    events.push(event);
  }
  const issues = new Set<Extract<SharedDiagnosticsResult, { action: 'failures' }>['issues'][number]>();
  if (from < cutoff) issues.add('expired');
  const boots = db.prepare(`SELECT * FROM boots${request.appBootId ? ' WHERE id=?' : ''}`).all(...(request.appBootId ? [request.appBootId] : []));
  if (request.appBootId && boots.length === 0) issues.add('missing');
  for (const boot of boots) {
    assertStoredBoot(boot);
    if (boot.cleared) issues.add('cleared');
    if (boot.purged_through > 0) issues.add('expired');
    if (db.prepare('SELECT first_missing_seq FROM coverage WHERE boot=?').get(boot.id)) issues.add('missing');
  }
  const last = events.at(-1);
  return { action: 'failures', events,
    ...(rows.length > 50 && last ? { before: { at: last.observedAt, boot: last.appBootId, seq: last.eventSeq } } : {}),
    issues: [...issues] };
}
