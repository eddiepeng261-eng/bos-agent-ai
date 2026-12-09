import { app, crashReporter } from 'electron';
import { join } from 'node:path';
import type { DoctorCase } from '../../shared/doctor.js';
import type { DiagnosticsRecorder } from '../diagnostics/recorder.js';
import type { DoctorService } from '../doctor/service.js';
import { DesktopLog } from '../desktop-log.js';
import { DesktopEvidence, type BootRecord, type UploadReceipt } from './store.js';
import { DesktopEvidenceRuntime } from './runtime.js';
import { readJson } from './files.js';
import { snapshotEvents } from './events.js';

/** Main owns boot identity, local paths and incident-to-case association. */
export class DesktopEvidenceCoordinator {
  readonly store: DesktopEvidence;
  readonly runtime: DesktopEvidenceRuntime;
  readonly log: DesktopLog;
  ready = false;
  startupComplete = false;
  constructor(userData: string, bootId: string, private readonly recorder: () => DiagnosticsRecorder | undefined,
    private readonly doctor: () => DoctorService) {
    this.store = new DesktopEvidence({ userData, bootId, version: `app-${app.getVersion()}`,
      beforeFreeze: async () => { await this.flush(); },
      freezeEvents: (boot, to, target, previous) => snapshotEvents(new URL('./desktop-evidence-events.js', import.meta.url),
        join(this.store.root, 'diagnostics-v1.sqlite'), boot, to, target, previous),
    });
    this.log = new DesktopLog(userData, { directory: this.store.bootDirectory, canAppend: bytes => this.store.reserveLogBytes(bytes) });
    this.runtime = new DesktopEvidenceRuntime(this.store, () => this.associate());
  }
  async initialize(): Promise<void> {
    try {
      await this.store.initialize();
      this.ready = true;
      this.runtime.start(app, crashReporter, this.recorder);
      await this.associate();
    } catch { process.stderr.write('BOSAGENT_DESKTOP_EVIDENCE_UNAVAILABLE\n'); }
  }
  private async associate(): Promise<void> {
    for (const incident of await this.store.list()) {
      if (incident.caseId) continue;
      try {
        let build = 'unknown';
        try { build = readJson<BootRecord>(join(this.store.root, 'boots', incident.bootId, 'boot.json')).build; } catch { /* unavailable old metadata */ }
        const caseId = await this.doctor().ensureIncidentCase({ ...incident, build });
        await this.store.linkCase(incident.id, caseId);
      } catch { this.runtime.main.write('incident_case_unavailable'); }
    }
  }
  async sources(item: DoctorCase) {
    if (!this.ready) return undefined;
    await this.flush();
    await this.store.maintainStorage();
    await this.store.archiveSdk();
    const incidents = await this.store.list();
    const bootId = item.evidence.appBootId;
    const relevant = incidents.filter(incident => incident.bootId === bootId);
    const associated = relevant.filter(incident => incident.caseId === item.id);
    const selected = [...associated, ...relevant.filter(incident => !associated.includes(incident))].slice(0, 4);
    return { root: this.store.root, logsDirectory: join(this.store.root, '..', 'logs'), bootId, currentBootId: this.store.bootId, incidentIds: selected.map(incident => incident.id),
      omittedIncidents: Math.max(0, relevant.length - selected.length) };
  }
  async receipt(ids: readonly string[], upload: UploadReceipt): Promise<void> {
    for (const id of ids) await this.store.receipt(id, upload);
  }
  async flush(): Promise<boolean> {
    return (await Promise.all([this.runtime.flush(), this.log.flush(), this.recorder()?.drain(1500) ?? true])).every(Boolean);
  }
  async close(clean: boolean, signal?: AbortSignal): Promise<void> {
    if (!this.ready || signal?.aborted) return;
    const flushed = await this.log.flush();
    if (!signal?.aborted) await this.runtime.close(clean && flushed && this.startupComplete, signal);
  }
}
