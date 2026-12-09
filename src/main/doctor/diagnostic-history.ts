import type { DoctorCase } from '../../shared/doctor.js';
import type { DiagnosticsEvent, DiagnosticsName } from '../../shared/diagnostics.js';
import type { DoctorDiagnosticContext } from '../../shared/doctor-diagnostic-context.js';
import type { SharedDiagnosticsRead, SharedDiagnosticsResult } from '../../shared/diagnostics-ui.js';

/** Previous boots remain explicitly separate from the case's immutable current-boot evidence. */
export async function readDoctorDiagnosticHistory(
  read: (request: SharedDiagnosticsRead) => Promise<SharedDiagnosticsResult>,
  item: DoctorCase,
  from: number,
  to = item.createdAt,
): Promise<DoctorDiagnosticContext['history']> {
  const boots: DoctorDiagnosticContext['history']['boots'][number][] = [];
  const issues = new Set<string>();
  try {
    const catalog = await read({ action: 'boots' });
    if (catalog.action !== 'boots') throw new Error('invalid_catalog');
    const candidates = catalog.boots.filter(boot => boot.appBootId !== item.evidence.appBootId && boot.openedAt <= to);
    if (candidates.length > 2) issues.add('history_boots_limited');
    for (const boot of candidates.slice(0, 2)) {
      const events: DiagnosticsEvent[] = [];
      const bootIssues = new Set<string>(boot.issues);
      const names: readonly DiagnosticsName[] = ['runtime.failure', 'gateway.request', 'host.failure', 'process.lifecycle', 'host.credential_storage'];
      for (const name of names) {
        let cursor: string | undefined;
        let count = 0;
        // Fill the per-name cap from the newest matching events: a bounded history sample
        // must describe the fault, not the beginning of the previous boot.
        do {
          const page = await read({ action: 'events', appBootId: boot.appBootId, watermark: boot.watermark,
            name, from, to, direction: 'newest', ...(cursor ? { cursor } : {}) });
          if (page.action !== 'events') throw new Error('invalid_page');
          for (const issue of page.issues) bootIssues.add(issue);
          const remaining = 50 - count;
          // Pages stay ascending; the newest page is fetched first, so prepend each batch.
          events.unshift(...page.events.slice(-remaining));
          count += Math.min(remaining, page.events.length);
          cursor = page.cursor;
          if (page.events.length > remaining || (cursor && count >= 50)) bootIssues.add('history_events_limited');
        } while (cursor && count < 50);

      }
      // Names are read separately; restore one chronological order for the reader.
      events.sort((a, b) => a.observedAt - b.observedAt || a.eventSeq - b.eventSeq);
      boots.push({ appBootId: boot.appBootId, openedAt: boot.openedAt, watermark: boot.watermark, issues: [...bootIssues], events });
    }
  } catch { issues.add('history_unavailable'); }
  return { boots, issues: [...issues] };
}
