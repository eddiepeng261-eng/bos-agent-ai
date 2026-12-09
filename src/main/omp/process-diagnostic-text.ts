import { diagnosticsReference, diagnosticsSessionReference } from "../diagnostics/omp-adapter.js";

export function sanitizeDiagnostic(text: string, maxLength = 2000): string {
  return text
    .replace(
      /\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{12,}|Bearer\s+\S+)\b/gi,
      "[REDACTED]",
    )
    .replace(
      /(?:api[_-]?key|token|secret|password)\s*[:=]\s*[^\s,;]+/gi,
      "credential=[REDACTED]",
    )
    .replace(/(?:\/Users\/[^\s]+|\/home\/[^\s]+|[A-Z]:\\[^\s]+)/g, "[PATH]")
    .slice(0, maxLength);
}

/** Keep bounded stderr sampling and observation isolated from process control. */
export function captureDiagnosticStderr(
  record: { stderrBytes: number; stderrTail: string; generation: string },
  sessionId: string,
  text: string,
  observe?: (sessionRef: string, text: string, processGenerationRef: string) => void,
): void {
  try {
    observe?.(diagnosticsSessionReference(sessionId), sanitizeDiagnostic(text.slice(0, 4096), 4096), diagnosticsReference("process", record.generation));
  } catch {
    /* Observation cannot interrupt process output handling. */
  }
  record.stderrBytes += Buffer.byteLength(text, "utf8");
  record.stderrTail = (record.stderrTail + text).slice(-8192);
}
