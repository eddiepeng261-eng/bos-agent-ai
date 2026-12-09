import type { DesktopEvidenceSources } from '../../shared/desktop-evidence.js';
import { EvidenceDirectory, type EvidenceReadRuntime } from '../diagnostics/evidence-file.js';
import { diagnosticModelIdentifier, doctorDiagnosticContextSchema, type DoctorDiagnosticContext } from '../../shared/doctor-diagnostic-context.js';
import { classifyDiagnosticFailure } from '../../shared/diagnostics-failure.js';
import type { DoctorNativeResource } from './native-evidence.js';
import { diagnosticsEntryReference, diagnosticsNativeSessionReference } from '../diagnostics/omp-adapter.js';

export interface DoctorDiagnosticSources {
  readonly from: number;
  readonly to: number;
  readonly resources: readonly DoctorNativeResource[];
  readonly logsDirectory?: string;
  readonly sdkLogRoot?: string;
  readonly desktop?: DesktopEvidenceSources;
  readonly nativeIssues: readonly string[];
  readonly history: DoctorDiagnosticContext['history'];
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function observedAt(value: unknown): number | undefined {
  const at = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isSafeInteger(at) && at >= 0 ? at : undefined;
}

/** Read only fixed scalar members of an oversized record. Never return its text. */
function oversizedFailure(line: string, nativeSessionId: string) {
  const role = /"message":\{"role":"(assistant|toolResult)"/.exec(line)?.[1];
  const entryId = /^\{"type":"message","id":"([^"]{1,200})"/.exec(line)?.[1];
  const at = /"timestamp":(\d{10,16})/.exec(line)?.[1];
  if (!role || !entryId || !at) return undefined;
  const errorMessage = /"errorMessage":"([^"]{0,512})"/.exec(line)?.[1];
  const failure = classifyDiagnosticFailure(errorMessage ?? undefined);
  return { observedAt: Number(at), boundary: role === 'assistant' ? 'model' as const : 'tool' as const,
    ...failure, entryRef: diagnosticsEntryReference(entryId, nativeSessionId) };
}

/** Fixed application-owned files only. Bodies are inspected solely for failure classification and never leave this worker. */
export async function readDoctorDiagnosticContext(sources: DoctorDiagnosticSources, runtime?: EvidenceReadRuntime): Promise<DoctorDiagnosticContext> {
  const sessions: DoctorDiagnosticContext['native']['sessions'][number][] = [];
  const nativeIssues = new Set(sources.nativeIssues);
  for (const resource of sources.resources.slice(0, 4)) {
    const issues = new Set<string>();
    const failures: DoctorDiagnosticContext['native']['sessions'][number]['failures'][number][] = [];
    const counts = { user: 0, assistant: 0, toolResult: 0 };
    let nativeSessionRef: string | undefined;
    let provider: string | undefined;
    let model: string | undefined;
    let lastMessageAt: number | undefined;
    try {
      const prefix = EvidenceDirectory.open(resource.directory, runtime).latestNativeTail(2 * 1024 * 1024);
      if (prefix.missing) { issues.add('native_not_recorded'); }
      else {
        if (prefix.changed) issues.add('native_source_changed');
        if (prefix.multiple) issues.add('native_latest_file_only');
        if (prefix.truncated) issues.add('native_tail_limited');
        const header: unknown = JSON.parse(prefix.header.toString('utf8'));
        if (!record(header) || header.type !== 'session' || typeof header.id !== 'string' || header.id.length > 200)
          throw new Error('invalid_header');
        nativeSessionRef = diagnosticsNativeSessionReference(header.id);
        const lines = prefix.data.toString('utf8').split('\n');
        if (prefix.truncated) lines.shift();
        if (lines.at(-1)) issues.add('native_incomplete_tail');
        lines.pop(); // Only complete JSONL records are evidence.
        for (const line of lines) {
          if (!line) continue;
          // An oversized record still carries a failure boundary. Classify it
          // from bounded scalars instead of dropping the whole entry, which
          // hid a real 503 behind an unrelated token count.
          if (Buffer.byteLength(line) > 256 * 1024) {
            issues.add('native_oversize_record');
            const failure = oversizedFailure(line, header.id);
            const at = failure?.observedAt;
            if (failure && at !== undefined && at >= sources.from && at <= sources.to) {
              lastMessageAt = Math.max(lastMessageAt ?? 0, at);
              failures.push(failure);
              if (failures.length > 32) { failures.shift(); issues.add('native_failures_limited'); }
            }
            continue;
          }
          let entry: unknown;
          try { entry = JSON.parse(line); } catch { issues.add('native_corrupt_record'); continue; }
          if (!record(entry)) { issues.add('native_invalid_record'); continue; }
          const message = record(entry.message) ? entry.message : undefined;
          const at = observedAt(entry.timestamp ?? message?.timestamp);
          if (at === undefined || at < sources.from || at > sources.to) continue;
          if (entry.type === 'model_change' && (entry.role === undefined || entry.role === 'default') && typeof entry.model === 'string') {
            const slash = entry.model.indexOf('/');
            if (slash > 0) {
              provider = diagnosticModelIdentifier(entry.model.slice(0, slash)) ?? provider;
              model = diagnosticModelIdentifier(entry.model.slice(slash + 1)) ?? model;
            }
          }
          if (entry.type !== 'message' || !message) continue;
          if (message.role === 'user' || message.role === 'assistant' || message.role === 'toolResult') counts[message.role]++;
          lastMessageAt = Math.max(lastMessageAt ?? 0, at);
          const messageProvider = diagnosticModelIdentifier(message.provider);
          const messageModel = diagnosticModelIdentifier(message.model);
          const failed = message.role === 'assistant' && message.stopReason === 'error' || message.role === 'toolResult' && message.isError === true;
          if (failed) {
            const failure = classifyDiagnosticFailure(message.role === 'assistant' ? message.errorMessage : undefined);
            failures.push({ observedAt: at, boundary: message.role === 'assistant' ? 'model' : 'tool', ...failure,
              ...(messageProvider ? { provider: messageProvider } : {}), ...(messageModel ? { model: messageModel } : {}),
              ...(typeof entry.id === 'string' && entry.id.length <= 200 ? { entryRef: diagnosticsEntryReference(entry.id, header.id) } : {}) });
            if (failures.length > 32) { failures.shift(); issues.add('native_failures_limited'); }
          }
          provider = messageProvider ?? provider;
          model = messageModel ?? model;
        }
      }
    } catch { issues.add('native_unavailable'); }
    sessions.push({ sessionRef: resource.sessionRef, ...(nativeSessionRef ? { nativeSessionRef } : {}),
      ...(provider ? { provider } : {}), ...(model ? { model } : {}), ...(lastMessageAt === undefined ? {} : { lastMessageAt }),
      messageCounts: counts, failures, issues: [...issues] });
  }
  if (sources.resources.length > 4) nativeIssues.add('native_sessions_limited');
  const records: DoctorDiagnosticContext['logs']['records'][number][] = [];
  const logIssues = new Set<string>();
  if (!sources.logsDirectory) logIssues.add('native_logs_unavailable');
  else {
    try {
      const sample = EvidenceDirectory.open(sources.logsDirectory, runtime).recentLogs();
      if (!sample.files.length) logIssues.add('native_logs_not_recorded');
      if (sample.limited) logIssues.add('native_log_files_limited');
      for (const file of sample.files) {
        if (file.changed) logIssues.add('native_logs_source_changed');
        if (file.truncated) logIssues.add('native_log_tail_limited');
        const lines = file.data.toString('utf8').split('\n');
        if (file.truncated) lines.shift();
        if (lines.at(-1)) logIssues.add('native_log_incomplete_tail');
        lines.pop();
        for (const line of lines) {
          if (!line) continue;
          let entry: unknown;
          try { entry = JSON.parse(line); } catch { logIssues.add('native_log_corrupt_record'); continue; }
          if (!record(entry) || entry.level !== 'error' && entry.level !== 'fatal') continue;
          const at = observedAt(entry.timestamp);
          if (at === undefined || at < sources.from || at > sources.to) continue;
          const failure = classifyDiagnosticFailure(record(entry.err) ? entry.err : record(entry.error) ? entry.error : entry.message);
          records.push({ observedAt: at, ...failure });
        }
      }
    } catch { logIssues.add('native_logs_unavailable'); }
  }
  records.sort((a, b) => a.observedAt - b.observedAt);
  if (records.length > 32) logIssues.add('native_log_errors_limited');
  return doctorDiagnosticContextSchema.parse({ schemaVersion: 1, sampledAt: Date.now(), from: sources.from, to: sources.to,
    native: { sessions, issues: [...nativeIssues] }, logs: { records: records.slice(-32), issues: [...logIssues] }, history: sources.history });
}
