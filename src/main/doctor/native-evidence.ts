import { EvidenceDirectory, type EvidenceReadRuntime } from '../diagnostics/evidence-file.js';
import { DOCTOR_WORKFLOW_LIMITS, type DoctorDetailGrant, type DoctorDetailCategory } from '../../shared/doctor-workflow.js';
import { redactDiagnosticCredentials } from '../../shared/diagnostics-content.js';
import { diagnosticsEntryReference, diagnosticsNativeSessionReference } from '../diagnostics/omp-adapter.js';

export interface DoctorNativeResource {
  readonly sessionRef: string;
  /** Main-resolved, index-owned session directory. Never accepted from Renderer. */
  readonly directory: string;
}
export interface DoctorNativeEvidence {
  readonly sampledAt: number;
  readonly text: string;
  readonly issues: readonly string[];
}
const MAX_SCAN = 8 * 1024 * 1024;
const MAX_LINE = 256 * 1024;
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function timestamp(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string') return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}
function textContent(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return '';
  return value.filter(record).filter(part => part.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n');
}
/** Run in the bounded evidence worker. Reads a stable complete prefix, never a product transcript projection. */
export async function readDoctorNativeEvidence(resources: readonly DoctorNativeResource[], grant: DoctorDetailGrant, runtime?: EvidenceReadRuntime): Promise<DoctorNativeEvidence> {
  const issues = new Set<string>(['native_sampling_is_not_fault_time', 'provider_request_not_reconstructed']);
  const entries: Record<string, unknown>[] = [];
  let used = 512;
  let scanned = 0;
  const categories = new Set<DoctorDetailCategory>(grant.categories);
  for (const resource of resources) {
    try {
      const prefix = EvidenceDirectory.open(resource.directory, runtime).latestNativeTail(MAX_SCAN - scanned);
      if (prefix.missing) { issues.add('native_not_recorded'); continue; }
      if (prefix.multiple) issues.add('native_latest_file_only');
      if (prefix.changed) issues.add('native_source_changed');
      if (prefix.truncated) issues.add('native_scan_limit');
      const boundary = prefix.data.length;
      let offset = 0;
      let carry = Buffer.alloc(0);
      let headerId: string | null = null;
      try {
        const header: unknown = JSON.parse(prefix.header.toString('utf8'));
        if (!record(header) || header.type !== 'session' || typeof header.id !== 'string' || header.id.length > 200)
          throw new Error('invalid_header');
        headerId = header.id;
      } catch { issues.add('native_invalid_header'); continue; }
      let stopped = false;
      const firstEntry = entries.length;
      // A tail read can begin inside a record; only complete JSONL lines are evidence.
      if (prefix.truncated) { const newline = prefix.data.indexOf(10); offset = newline < 0 ? boundary : newline + 1; }
      while (offset < boundary && !stopped) {
        const chunk = prefix.data.subarray(offset, Math.min(offset + 64 * 1024, boundary));
        const bytesRead = chunk.length;
        offset += bytesRead; scanned += bytesRead;
        carry = Buffer.concat([carry, chunk.subarray(0, bytesRead)]);
        let newline: number;
        while ((newline = carry.indexOf(10)) >= 0) {
          const line = carry.subarray(0, newline);
          carry = carry.subarray(newline + 1);
          if (line.byteLength > MAX_LINE) { issues.add('native_oversize_record'); continue; }
          if (!line.length) continue;
          let entry: unknown;
          try { entry = JSON.parse(line.toString('utf8')); }
          catch { issues.add('native_corrupt_record'); continue; }
          if (!record(entry)) { issues.add('native_invalid_record'); continue; }
          if (entry.type === 'title' || entry.type === 'session') continue;
          if (!headerId) { issues.add('native_missing_header'); stopped = true; break; }
          if (entry.type !== 'message' || !record(entry.message)) continue;
          const at = timestamp(entry.timestamp ?? entry.message.timestamp);
          if (at === null) { issues.add('native_time_unknown'); continue; }
          if (at < grant.from || at > grant.to) continue;
          const message = entry.message;
          const role = message.role;
          const selected: { category: DoctorDetailCategory; content: string }[] = [];
          if (role === 'user' && categories.has('user_messages')) selected.push({ category: 'user_messages', content: textContent(message.content) });
          if (role === 'assistant') {
            if (categories.has('assistant_messages')) {
              const text = textContent(message.content);
              selected.push({ category: 'assistant_messages', content: message.stopReason === 'error'
                ? JSON.stringify({ text, stopReason: 'error',
                    ...(typeof message.errorMessage === 'string' ? { errorMessage: message.errorMessage } : {}),
                    ...(typeof message.provider === 'string' ? { provider: message.provider } : {}),
                    ...(typeof message.model === 'string' ? { model: message.model } : {}) })
                : text });
            }
            if (categories.has('tool_arguments') && Array.isArray(message.content)) {
              for (const part of message.content) {
                if (record(part) && part.type === 'toolCall' && part.arguments !== undefined) {
                  selected.push({ category: 'tool_arguments', content: JSON.stringify(part.arguments) });
                }
              }
            }
          }
          if (role === 'toolResult' && categories.has('tool_results')) selected.push({ category: 'tool_results', content: textContent(message.content) });
          for (const item of selected) {
            if (!item.content) continue;
            const redacted = redactDiagnosticCredentials(item.content);
            if (redacted.redacted) issues.add('credentials_redacted');
            const projected = { sessionRef: resource.sessionRef, nativeSessionRef: diagnosticsNativeSessionReference(headerId),
              entryRef: typeof entry.id === 'string' ? diagnosticsEntryReference(entry.id, headerId) : null,
              observedAt: at, category: item.category, content: redacted.text };
            const bytes = Buffer.byteLength(JSON.stringify(projected), 'utf8') + 2;
            // The scan is a tail, so a full detail budget must drop its oldest entries:
            // keeping them would spend the export on messages furthest from the fault.
            if (used + bytes > DOCTOR_WORKFLOW_LIMITS.detailBytes - 2048) {
              issues.add('native_detail_budget');
              while (entries.length > firstEntry && used + bytes > DOCTOR_WORKFLOW_LIMITS.detailBytes - 2048)
                used -= Buffer.byteLength(JSON.stringify(entries.shift()!), 'utf8') + 2;
              if (used + bytes > DOCTOR_WORKFLOW_LIMITS.detailBytes - 2048) { stopped = true; break; }
            }
            entries.push(projected); used += bytes;
          }
          if (stopped) break;
        }
        if (carry.length > MAX_LINE) { issues.add('native_oversize_record'); carry = Buffer.alloc(0); }
      }
      if (carry.length) issues.add('native_incomplete_prefix');
    } catch { issues.add('native_unavailable'); }
    if (scanned >= MAX_SCAN) { issues.add('native_scan_limit'); break; }
  }
  if (!entries.length) issues.add('native_no_matching_content');
  const sampledAt = Date.now();
  const text = JSON.stringify({ schemaVersion: 1, sampledAt, grant: { from: grant.from, to: grant.to, categories: grant.categories }, entries, issues: [...issues] });
  if (Buffer.byteLength(text, 'utf8') > DOCTOR_WORKFLOW_LIMITS.detailBytes) throw new Error('capacity');
  return { sampledAt, text, issues: [...issues] };
}
