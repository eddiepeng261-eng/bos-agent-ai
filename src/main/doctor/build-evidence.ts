import { selectDoctorEvents } from "./event-selection.js";
import { diagnosticTimeWindow } from "./evidence-scope.js";
import { filterLogWindow, type LogWindow } from '../desktop-evidence/time-window.js';
import { collectDesktopEvidence } from '../desktop-evidence/collector.js';
import { createEvidenceBundle } from '../diagnostics/evidence-bundle.js';
import { EVIDENCE_MAX_UNPACK_BYTES, EvidenceError, type CreateEvidenceBundleInput } from '../../shared/diagnostics-evidence.js';
import type { EvidenceSdkLogCapture } from '../../shared/evidence-resources.js';
import { redactDiagnosticCredentials } from '../../shared/diagnostics-content.js';
import { DOCTOR_WORKFLOW_LIMITS } from '../../shared/doctor-workflow.js';
import { readDoctorNativeEvidence } from './native-evidence.js';
import { EvidenceDirectory } from '../diagnostics/evidence-file.js';
import { nativeSdkLog } from '../diagnostics/native-sdk-log.js';
import { readDoctorDiagnosticContext } from './native-diagnostics.js';
import type { DoctorEvidenceJob } from './evidence-worker.js';
import { matchesDiagnosticFailure } from '../../shared/application-errors.js';

type Attachments = NonNullable<CreateEvidenceBundleInput['attachments']>;

/** Capacity recovery rebuilds only local evidence; SDK delivery is never replayed. */
export async function buildDoctorEvidence(job: DoctorEvidenceJob, attachments: Attachments) {
  for (const hours of [48, 24] as const) {
    try { return await collect(job, attachments, hours); }
    catch (error) {
      if (!(error instanceof EvidenceError) || error.code !== 'unpack_budget_exceeded') throw error;
      if (hours === 24) throw new Error(attachments.length ? 'attachment_capacity' : 'capacity');
    }
  }
  throw new Error('capacity');
}
async function collect(job: DoctorEvidenceJob, attachments: Attachments, hours: 48 | 24) {
  const capturedAt = typeof job.input.capturedAt === 'number' ? job.input.capturedAt : Date.parse(String(job.input.capturedAt));
  if (!Number.isFinite(capturedAt)) throw new Error('invalid');
  const { from, to } = diagnosticTimeWindow(capturedAt, job.input.scope.failure?.observedAt, hours);
  const issues = [`diagnostic_window_${hours}h`];
  if (hours === 24) issues.push('diagnostic_capacity_fallback_24h');
  const attachmentBytes = attachments.reduce((sum, file) => sum + file.data.byteLength, 0);
  const sessionBudget = hours === 48 ? 100 * 1024 * 1024 : Math.max(64 * 1024, Math.min(100 * 1024 * 1024, EVIDENCE_MAX_UNPACK_BYTES - attachmentBytes - 20 * 1024 * 1024));
  const sources = job.diagnosticSources ? { ...job.diagnosticSources, from, to,
    history: { ...job.diagnosticSources.history, boots: job.diagnosticSources.history.boots.map(boot => ({ ...boot, events: boot.events.filter(event => event.observedAt >= from && event.observedAt <= to) })) } } : undefined;
  const native = job.detailGrant ? await readDoctorNativeEvidence(job.resources, job.detailGrant, job.safeReadRuntime) : null;
  const details = native ? [{ id: 'native-content', name: 'native-content.json', scope: 'explicit-session-time-categories', content: native.text, authorized: true }] : [];
  const diagnosticContext = sources ? await readDoctorDiagnosticContext(sources, job.safeReadRuntime) : undefined;
  let sessionHistory: CreateEvidenceBundleInput['sessionHistory'];
  if (job.includesSessionHistory) {
    const resource = sources?.resources.find(item => item.sessionRef === job.input.scope.sessionRef);
    if (!resource || job.input.scope.kind !== 'session' || !job.input.scope.sessionRef) throw new Error('unauthorized');
    const sample = EvidenceDirectory.open(resource.directory, job.safeReadRuntime).sessionHistoryWindow(from, to, sessionBudget);
    if (sample.changed) issues.push('session_history_changed_during_read');
    if (sample.capacityTrimmed && hours === 48) throw new EvidenceError('unpack_budget_exceeded', '48h history exceeds budget');
    if (sample.truncated) issues.push('session_history_records_omitted');
    if (!sample.missing && sample.data.length)
      sessionHistory = { sessionRef: resource.sessionRef, data: sample.data, authorized: true };
  }
  const sdkLogs = sources?.sdkLogRoot ? collectSdkLogs(
    EvidenceDirectory.open(sources.sdkLogRoot, job.safeReadRuntime), hours === 24 ? { from, to } : undefined,
  ) : undefined;
  const desktop = sources?.desktop ? collectDesktopEvidence(sources.desktop, job.safeReadRuntime, { from, to }, {
    skipSdkArchives: Boolean(sdkLogs) && (!sources.desktop.currentBootId || sources.desktop.bootId === sources.desktop.currentBootId),
  }) : undefined;
  const reference = job.input.scope.failure;
  const selected = reference && job.input.events.find(event => event.name === 'host.failure' && matchesDiagnosticFailure(event, reference));
  const turnRef = selected?.name === 'host.failure' ? selected.fields.turnRef : undefined;
  let events = job.input.events.filter(event => event.observedAt >= from && (event.observedAt <= to ||
    (event.name === 'host.reply_sync' && event.fields.turnRef === turnRef && event.observedAt <= capturedAt)));
  if (hours === 24) {
    const reduced = selectDoctorEvents(events, 2 * 1024 * 1024, reference);
    events = reduced.events;
    issues.push(...reduced.issues);
    if (events.length < job.input.events.length) issues.push('export_events_omitted');
  }
  const input = { ...job.input, events, attachments, details, ...(desktop ? { desktopFiles: desktop.files } : {}), ...(diagnosticContext ? { diagnosticContext } : {}),
    ...(sdkLogs ? { sdkLogs } : {}), ...(sessionHistory ? { sessionHistory } : {}),
    issues: [...issues, ...job.input.issues.filter(issue => issue !== 'native_history_not_read' && issue !== 'previous_boots_not_included'), ...(native?.issues ?? []), ...(desktop?.issues ?? [])] };
  const result = await createEvidenceBundle(input, job.sopText === undefined ? undefined : { sopText: job.sopText });
  if (2 * result.zipBuffer.byteLength + job.stagedBytes > DOCTOR_WORKFLOW_LIMITS.packageBytes)
    throw new EvidenceError('unpack_budget_exceeded', 'Task staging budget exceeded');
  return result;
}


function collectSdkLogs(directory: EvidenceDirectory, window?: LogWindow): EvidenceSdkLogCapture[] {
  return (['app.log', 'sdk.log'] as const).map(sourceName => {
    try {
      const sample = directory.sdkLogTail(sourceName);
      const native = nativeSdkLog(sample.data, sample.nativeLogg);
      const metadata = { sourceName, sourceBytes: sample.size, capturedBytes: sample.data.length, changed: sample.changed };
      if (native) return { ...metadata, format: 'native-logg', data: native.data, redacted: native.redacted,
        truncated: sample.truncated || native.truncated, status: native.data.length ? 'included' : 'unavailable' };
      let text = sample.data.toString('utf8');
      if (sample.truncated) {
        // A bounded tail can start inside a credential block. Resume at a timestamped record.
        const firstRecord = /^\[\d{4}-\d{2}-\d{2}[ T]/m.exec(text);
        text = firstRecord ? text.slice(firstRecord.index) : '';
      }
      const redacted = redactDiagnosticCredentials(text);
      const data = Buffer.from(window ? filterLogWindow(redacted.text, window).text : redacted.text, 'utf8');
      return { ...metadata, data, truncated: sample.truncated, redacted: redacted.redacted,
        status: data.length ? 'included' : 'missing' };
    } catch (error) {
      const missing = error instanceof EvidenceError && error.code === 'missing_entry';
      return { sourceName, data: Buffer.alloc(0), sourceBytes: missing ? 0 : null, capturedBytes: 0,
        truncated: false, changed: false, redacted: false, status: missing ? 'missing' : 'unavailable' };
    }
  });
}
