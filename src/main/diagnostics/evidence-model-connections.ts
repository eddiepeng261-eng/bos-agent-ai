import type { EvidenceManifest } from "../../shared/diagnostics-evidence.js";
import { modelHttpAttemptSchema } from "../../shared/model-http-diagnostics.js";
import { modelConnectionLogSchema, type ModelConnectionLogRow, type ModelConnectionLogSummary } from "../../shared/model-connection-log-summary.js";

/** Read only checksum-verified inventory. Never merge app logs into session event counts. */
export function readModelConnectionLogs(entries: ReadonlyMap<string, Buffer>, manifest: EvidenceManifest): ModelConnectionLogSummary {
  const rows: ModelConnectionLogRow[] = [];
  let invalidRows = 0, omittedRows = 0;
  const capturedAt = Date.parse(manifest.capturedAt);
  for (const file of manifest.files) {
    if (!/^desktop\/logs\/[^/]+\/desktop\.log(?:\.[12])?$/.test(file.path)) continue;
    const bytes = entries.get(file.path);
    if (!bytes) continue;
    for (const [index, line] of bytes.toString("utf8").split("\n").entries()) {
      if (!line.trim()) continue;
      if (Buffer.byteLength(line) > 4096) { invalidRows++; continue; }
      let value: unknown;
      try { value = JSON.parse(line); } catch { invalidRows++; continue; }
      if (!value || typeof value !== "object" || !("event" in value) || !["model.verification", "model.operation", "model.http"].includes(String(value.event))) continue;
      const parsed = modelConnectionLogSchema.safeParse(value);
      if (!parsed.success || Date.parse(parsed.data.timestamp) > capturedAt) { invalidRows++; continue; }
      // A strict shape within an outer log envelope: project only declared keys.
      const request = parsed.data.event === "model.http" ? modelHttpAttemptSchema.safeParse(Object.fromEntries(
        Object.keys(modelHttpAttemptSchema.shape).filter(key => key in value).map(key => [key, (value as Record<string, unknown>)[key]]))) : undefined;
      if (request && !request.success) { invalidRows++; continue; }
      rows.push({ ...parsed.data, reference: `${file.path}:${index + 1}`, ...(request?.success ? { request: request.data } : {}) });
    }
  }
  rows.sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.reference.localeCompare(b.reference));
  omittedRows = Math.max(0, rows.length - 100);
  const failures = new Set(rows.filter(row => row.outcome === "failed").map(row => row.operationRef));
  return { scope: "application_logs_not_session_attributed", rows: rows.slice(-100), failedOperations: failures.size, omittedRows, invalidRows,
    limitations: ["Desktop connection logs are application-scoped; they do not establish ownership by the selected session or reported fault.",
      "An upstream error hint is a bounded response signature, not a proven root cause. Endpoints retain domains and routes; URL credentials and service text are excluded.",
      "Only exported log fragments were scanned. Missing rows or HTTP status are unknown, not success. Historical summaryMarkdown may omit these logs; use this recomputed section."] };
}
