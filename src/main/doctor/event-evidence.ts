import type { DoctorCase, DoctorRead, DoctorReadResult } from '../../shared/doctor.js';
import type { DiagnosticsEvent, DiagnosticsName } from '../../shared/diagnostics.js';
import { diagnosticTimeWindow, doctorFaultTime } from './evidence-scope.js';
import { matchesDiagnosticFailure } from '../../shared/application-errors.js';
import { DoctorEventSelection } from './event-selection.js';

const PRIORITY_EVIDENCE_BYTES = 512 * 1024;
type EvidenceWindow = { from: number; to: number; name?: DiagnosticsName; direction?: 'newest' };

/** Discover failures before normal traffic; retain bounded scheduled facts and newest context. */
export async function readDoctorEventEvidence(read: (request: DoctorRead) => Promise<DoctorReadResult>,
  item: DoctorCase, budget: number, assertActive: () => void) {
  const reference = item.target.kind === 'application' ? item.target.failure : undefined;
  const fullWindow = diagnosticTimeWindow(item.createdAt, doctorFaultTime(item));
  const direction = reference ? 'oldest' : 'newest';
  const selection = new DoctorEventSelection(budget, reference);
  const issues = selection.issues;
  for (const issue of item.evidence.issues) issues.add(issue);
  const watermark = item.evidence.watermark;
  if (watermark === null) { issues.add('missing'); return { events: [], issues }; }
  const focused = (event: DiagnosticsEvent) => item.target.kind !== 'session' || !event.scope.sessionId ||
    event.scope.sessionId === item.evidence.sessionRef;
  let unavailable = false;
  const scan = async (windows: EvidenceWindow[], consume: (event: DiagnosticsEvent) => boolean | void) => {
    let pages = 0, scannedBytes = 0;
    for (const window of windows) {
      const traversal = window.direction ?? direction;
      let cursor: string | undefined;
      do {
        assertActive();
        if (++pages > 4096 || scannedBytes >= 64 * 1024 * 1024) { issues.add('export_event_scan_budget'); return; }
        const application = !window.name || item.target.kind === 'application';
        const result = await read({ action: 'events', application, caseId: item.id, ...window, direction: traversal, ...(cursor ? { cursor } : {}) });
        assertActive();
        if (result.type !== 'events') {
          issues.add(result.type === 'unavailable' ? result.issue : 'events_unavailable'); unavailable = true; return;
        }
        for (const issue of result.page.issues) issues.add(issue);
        scannedBytes += Math.max(result.page.scannedBytes, result.page.encodedBytes, 1);
        const candidates = [...result.page.events].sort((a, b) => traversal === 'newest' ? b.eventSeq - a.eventSeq : a.eventSeq - b.eventSeq);
        for (const event of candidates) {
          if (event.appBootId !== item.evidence.appBootId || event.eventSeq > watermark ||
              event.observedAt < window.from || event.observedAt > window.to ||
              (window.name && event.name !== window.name) || (!application && !focused(event))) continue;
          if (consume(event) === false) return;
        }
        const next = result.page.cursor;
        if (next && next === cursor) { issues.add('export_event_scan_budget'); return; }
        cursor = next;
      } while (cursor);
    }
  };
  const windows = reference ? [{ from: Math.max(fullWindow.from, reference.observedAt - 5000),
    to: Math.min(fullWindow.to, reference.observedAt + 5000) }, fullWindow] : [fullWindow];
  let selectedTurn: string | undefined;
  await scan(windows, event => {
    if (!focused(event)) return;
    selection.failure(event);
    if (reference && event.name === "host.failure" && matchesDiagnosticFailure(event, reference))
      selectedTurn = event.fields.turnRef;
  });
  if (!unavailable && selectedTurn && item.createdAt > fullWindow.to) {
    // A long reply can finish after the surrounding fault window. Export only
    // the exact turn's content-free terminal result from the same fixed snapshot.
    await scan([{ from: fullWindow.to + 1, to: item.createdAt, name: "host.reply_sync", direction: "newest" }], event => {
      if (event.name !== "host.reply_sync" || event.fields.turnRef !== selectedTurn) return;
      selection.contextAndNormal(event);
      return false;
    });
  }
  if (!reference && !unavailable) {
    const priorityWindows: EvidenceWindow[] = [{ ...fullWindow, name: 'host.scheduled' },
      ...(item.target.kind === 'session' ? [{ ...fullWindow, name: 'gateway.request' as const }] : [])];
    let scheduled = false;
    for (const window of priorityWindows) {
      if (unavailable || (window.name === 'gateway.request' && !scheduled)) break;
      let bytes = 0;
      const limit = Math.min(PRIORITY_EVIDENCE_BYTES, Math.floor(budget / 4));
      await scan([window], event => {
        const size = Buffer.byteLength(JSON.stringify(event)) + 1;
        if (bytes + size > limit) return false;
        bytes += size;
        if (selection.reserve(event) && event.name === 'host.scheduled') scheduled = true;
      });
    }
  }
  if (!unavailable) await scan([fullWindow], event => {
    if (focused(event)) selection.contextAndNormal(event);
    else selection.normal(event);
  });
  const events = selection.finish();
  if (reference && !events.some(event => matchesDiagnosticFailure(event, reference))) issues.add('referenced_failure_missing');
  return { events, issues };
}
