import { type LogWindow } from './time-window.js';
import { createHash } from 'node:crypto';
import { EvidenceError } from '../../shared/diagnostics-evidence.js';
import { EvidenceDirectory, type EvidenceReadRuntime } from '../diagnostics/evidence-file.js';
import { nativeSdkLog } from '../diagnostics/native-sdk-log.js';
import { bootRecordSchema, incidentSchema, capturedFileSchema, isDesktopSourcePath, DESKTOP_LOG_FILE_BYTES, DESKTOP_BUNDLE_BYTES, DESKTOP_BUNDLE_FILES,
  type DesktopEvidenceSources, type DesktopEvidenceFile } from '../../shared/desktop-evidence.js';
import { validateEvent } from '../../shared/diagnostics.js';
import { redactDiagnosticCredentials } from '../../shared/diagnostics-content.js';
import { safeConsoleText } from './text-log.js';
import { desktopBundleLayout } from './bundle-layout.js';

/** Fixed app-owned files only; dumps, SDK databases and session bodies are excluded. */
export function collectDesktopEvidence(source: DesktopEvidenceSources, runtime?: EvidenceReadRuntime, window?: LogWindow,
  { skipSdkArchives = false } = {}) {
  const directory = EvidenceDirectory.open(source.root, runtime);
  const files: DesktopEvidenceFile[] = [];
  const inventory: Record<string, unknown>[] = [];
  const issues = new Set<string>();
  let bytes = 0;
  const add = (path: string, data: Buffer): boolean => {
    if (bytes + data.length > DESKTOP_BUNDLE_BYTES - 128 * 1024 || files.length >= DESKTOP_BUNDLE_FILES - 2) {
      issues.add('desktop_export_capacity'); return false;
    }
    files.push({ path: `desktop/${path}`, data }); bytes += data.length; return true;
  };
  const metadata = (path: string, parse: (value: unknown) => unknown): unknown => {
    try {
      const value = parse(JSON.parse(directory.read(path, 16 * 1024).toString('utf8')));
      add(path, Buffer.from(JSON.stringify(value, null, 2)));
      return value;
    } catch { inventory.push({ path, status: 'missing_or_invalid' }); issues.add('desktop_source_unavailable'); return undefined; }
  };
  const log = (path: string, bootId: string | null, capture?: { sha256: string; truncated: boolean }, optional = false, reader = directory) => {
    const exportPath = bootId === null ? `unassigned/logs/${path}` : path;
    try {
      const isSdkArchive = path.includes('/sdk/');
      const archive = isSdkArchive ? reader.desktopTail(path, DESKTOP_LOG_FILE_BYTES) : undefined;
      // Older archives may start inside a native frame after bounded capture.
      const native = archive ? nativeSdkLog(archive.data, archive.data.includes(0), true) : undefined;
      const selected = window && !native ? reader.desktopWindow(path, DESKTOP_LOG_FILE_BYTES, window) : undefined;
      const sample = selected ?? archive ?? reader.desktopTail(path, DESKTOP_LOG_FILE_BYTES);
      const sourceHash = selected ? selected.sourceSha256 : !sample.truncated ? createHash('sha256').update(sample.data).digest('hex') : undefined;
      if (capture && sourceHash && sourceHash !== capture.sha256)
        throw new Error('checksum_mismatch');
      const truncated = sample.truncated || Boolean(native && (native.truncated || capture?.truncated));
      if (truncated) issues.add('desktop_source_truncated');
      if (sample.changed) issues.add('desktop_source_changed');
      if (native) {
        const included = native.data.length > 0 && add(exportPath, native.data);
        if (!native.data.length) issues.add('desktop_source_unavailable');
        inventory.push({ path: exportPath, bootId, format: 'native-logg', timeWindowApplied: false, credentialLinesRedacted: native.redacted,
          status: included ? 'included' : native.data.length ? 'capacity' : 'missing_or_invalid', sourceBytes: sample.size,
          capturedBytes: sample.data.length, exportedBytes: included ? native.data.length : 0,
          sha256: included ? createHash('sha256').update(native.data).digest('hex') : null, truncated, changed: sample.changed });
        return;
      }
      let text = sample.data.toString('utf8');
      if (sample.truncated && !selected) {
        const newline = text.indexOf('\n'); text = newline < 0 ? '' : text.slice(newline + 1);
      }
      if (selected?.windowOmitted) issues.add('desktop_records_outside_window_or_unknown_time');
      if (selected?.scanTruncated) issues.add('desktop_scan_limit');
      if (path.endsWith('events.jsonl')) {
        text = text.split('\n').filter(Boolean).flatMap(line => {
          try { const event: unknown = JSON.parse(line); validateEvent(event); if (event.appBootId !== bootId) throw new Error(); return [JSON.stringify(event)]; }
          catch { issues.add('desktop_events_invalid'); return []; }
        }).join('\n');
      } else {
        // Console and stderr were filtered at collection; repeat the bounded filter on export.
        // Native SDK text follows the existing credential-line redaction policy.
        text = isSdkArchive ? redactDiagnosticCredentials(text).text :
          text.split('\n').map(line => safeConsoleText([line])).join('\n');
      }
      const data = Buffer.from(text, 'utf8'), included = add(exportPath, data);
      inventory.push({ path: exportPath, bootId, status: included ? 'included' : 'capacity', sourceBytes: sample.size,
        capturedBytes: sample.data.length, exportedBytes: included ? data.length : 0,
        sha256: included ? createHash('sha256').update(data).digest('hex') : null,
        truncated: sample.truncated, changed: sample.changed,
        ...(selected ? { scannedBytes: selected.scannedBytes, scanTruncated: selected.scanTruncated, omittedRecords: selected.omittedRecords } : {}) });
    } catch (error) {
      const absent = optional && error instanceof EvidenceError && error.code === 'missing_entry';
      inventory.push({ path: exportPath, bootId, status: absent ? 'not_recorded' : 'missing_or_invalid' });
      if (!absent) issues.add('desktop_source_unavailable');
    }
  };
  const incidents: { id: string; bootId: string; reason: string; capture: string; caseId?: string; from: number; to: number }[] = [];
  for (const id of source.incidentIds.slice(0, 4)) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) continue;
    const value = metadata(`incidents/${id}/manifest.json`, value => {
      const item = incidentSchema.parse(value); if (item.id !== id) throw new Error('identity_mismatch'); return item;
    });
    if (!value) continue;
    const item = incidentSchema.parse(value);
    if (!item.bootId.startsWith('legacy-')) incidents.push({ id, bootId: item.bootId, reason: item.reason, capture: item.capture, caseId: item.caseId, from: item.from, to: item.to });
    if (window && (item.to < window.from || item.from > window.to)) continue;
    if (item.capture !== 'complete') issues.add('desktop_incident_partial');
    if (!item.caseId) issues.add('desktop_incident_case_missing');
    if (item.upload?.status === 'unknown' || item.upload?.status === 'uploading') issues.add('desktop_upload_unknown');
    // Newest/live log first, then rotations. Each file remains attributed to its original boot.
    for (const file of [...item.files].sort((a, b) => Number(/\.[12]$/.test(a.path)) - Number(/\.[12]$/.test(b.path)))) {
      if (skipSdkArchives && file.path.startsWith('sdk/')) continue;
      const path = `incidents/${id}/evidence/${file.path}`;
      if (file.path.endsWith('.json')) metadata(path, value => {
        if (file.path === 'boot.json') return bootRecordSchema.parse(value);
        const sdk = sdkCapture(value); if (sdk.issues.length) issues.add('desktop_sdk_partial'); return sdk;
      });
      else log(path, item.bootId, file);
    }
  }
  if (/^[A-Za-z0-9_-]{1,64}$/.test(source.bootId)) {
    const base = `boots/${source.bootId}`;
    metadata(`${base}/boot.json`, value => { const boot = bootRecordSchema.parse(value); if (boot.bootId !== source.bootId) throw new Error(); return boot; });
    for (const name of ['desktop-startup', 'desktop', 'main-console', 'renderer-console', 'sdk-calls']) {
      log(`${base}/${name}.log`, source.bootId, undefined, true);
      for (const rotation of [1, 2]) {
        log(`${base}/${name}.log.${rotation}`, source.bootId, undefined, true);
      }
    }
    for (const suffix of ['', '.1', '.2']) log(`${base}/omp/stderr.log${suffix}`, source.bootId, undefined, true);
    if (!skipSdkArchives) {
      const sdk = metadata(`${base}/sdk-capture.json`, sdkCapture) as ReturnType<typeof sdkCapture> | undefined;
      if (sdk?.issues.length) issues.add('desktop_sdk_partial');
      for (const file of sdk?.files ?? []) if (isDesktopSourcePath(file.path)) log(`${base}/${file.path}`, source.bootId, file);
    }
  }
  // Existing standalone PC logs are sampled at report time, without inventing a boot or incident.
  if (source.logsDirectory) {
    const reader = EvidenceDirectory.open(source.logsDirectory, runtime);
    for (const name of ['desktop-startup', 'desktop', 'main-console', 'renderer-console', 'sdk-calls']) {
      for (const suffix of ['', '.1', '.2']) log(`${name}.log${suffix}`, null, undefined, true, reader);
    }
  }
  let overflow: unknown = null;
  try {
    const value = JSON.parse(directory.read('incidents/overflow.json', 16 * 1024).toString('utf8'));
    if (value?.issue === 'incident_capacity') { overflow = { at: value.at, issue: 'incident_capacity' }; issues.add('desktop_incident_capacity'); }
  } catch { /* optional overflow summary */ }
  if (source.omittedIncidents) issues.add('desktop_incidents_omitted');
  const layout = desktopBundleLayout(files, undefined, source.currentBootId);
  const index = Buffer.from(JSON.stringify({ version: 1, layoutVersion: 3, capturedAt: Date.now(), currentBootId: source.currentBootId ?? source.bootId, selectedBootId: source.bootId,
    window, timeZone: layout.timeZone, directories: layout.directories, incidents, omittedIncidents: source.omittedIncidents, overflow,
    crashDumps: { included: false, reason: 'local_only' },
    files: inventory.map(file => ({ ...file, sourcePath: file.path, path: layout.rename(String(file.path)) })), issues: [...issues] }, null, 2));
  layout.files.push({ path: 'desktop/index.json', data: index },
    { path: 'desktop/日志说明.md', data: Buffer.from(layout.guide, 'utf8') });
  return { files: layout.files, issues: [...issues] };
}
function sdkCapture(value: unknown) {
  if (!value || typeof value !== 'object' || !('files' in value) || !Array.isArray(value.files)) throw new Error('invalid_sdk_capture');
  return { files: value.files.slice(0, 4).map(file => capturedFileSchema.parse(file)),
    issues: 'issues' in value && Array.isArray(value.issues) ? value.issues.filter(issue => typeof issue === 'string' && /^[a-z_]{1,64}$/.test(issue)).slice(0, 16) : [] };
}
