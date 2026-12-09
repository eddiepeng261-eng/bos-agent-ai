import { modelRequestMetadata } from "./model-request-metadata.js";
import type { ModelHttpAttempt } from "../../shared/model-http-diagnostics.js";
import type { DiagnosticFailureReason } from "../../shared/diagnostics-failure.js";
import type { VerificationFailure } from "../omp/model-connection-verifier.js";
import type { HostDiagnosticsAdapter } from "./host-adapter.js";
import { diagnosticsReference } from "./omp-adapter.js";
import type { DesktopLogSink } from "../desktop-log.js";
import type { VerificationResult } from "../omp/model-verification-trace.js";

/** The existing PC log can compare successful dev probes with failed builds. */
export function recordModelVerificationResult(result: VerificationResult, log?: Pick<DesktopLogSink, "record">, packaged?: boolean): void {
  if (!log) return;
  const { network, requests, ...verification } = result.verification;
  const { requests: operationRequests, ...operation } = result.modelOperation ?? {};
  try {
    log.record("model.verification", {
      operationRef: diagnosticsReference("operation", result.operationId), outcome: result.outcome,
      ...verification, ...(network ?? {}), ...operation, ...(packaged !== undefined ? { packaged } : {}),
      // Both totals use the same millisecond unit; request time is relative to
      // the most recent HTTP attempt, total time includes discovery and save.
      ...(network ? { elapsedMs: verification.elapsedMs ?? 0, requestElapsedMs: network.elapsedMs } : {}),
    }, result.outcome === "failed" ? "error" : "info");
    recordModelHttpAttempts(diagnosticsReference("operation", result.operationId), requests ?? operationRequests, log);
  } catch { /* Logging cannot change verification or persistence. */ }
}

function reason(failure: VerificationFailure): DiagnosticFailureReason {
  if (failure.httpStatus === 401) return "authentication";
  if (failure.httpStatus === 402) return "quota";
  if (failure.httpStatus === 403) return "permission";
  if (failure.httpStatus === 404) return "not_found";
  if (failure.httpStatus === 429) return "rate_limit";
  if (failure.httpStatus && failure.httpStatus >= 500) return "upstream";
  if (failure.verification.failure === "timeout") return "timeout";
  if (failure.verification.failure === "network") return "network";
  if (failure.verification.failure === "upstream") return "upstream";
  return "unknown";
}

/** Failures are application-scoped; no session or raw service text is invented. */
export function recordModelVerificationFailure(failure: VerificationFailure, diagnostics?: HostDiagnosticsAdapter): void {
  const operationRef = diagnosticsReference("operation", failure.operationId);
  const fields = { boundary: "model" as const, outcome: "failed" as const, reasonCode: reason(failure),
    verification: { ...failure.verification, requests: modelRequestMetadata(failure.verification.requests) }, ...(failure.modelOperation ? { modelOperation: failure.modelOperation } : {}), ...(failure.httpStatus ? { httpStatus: failure.httpStatus } : {}),
    ...(failure.errorChain ? { errorChain: failure.errorChain } : {}) };
  try { diagnostics?.recordRuntimeFailure({ hostOperationId: operationRef }, fields); } catch { /* Observability is best-effort. */ }
  try { console.warn("[model-verification]", JSON.stringify({ operationRef, ...fields })); } catch { /* Console failure cannot affect verification. */ }
}

/** One bounded row per actual request, including optional catalog fallback. */
export function recordModelHttpAttempts(operationRef: string, requests: readonly ModelHttpAttempt[] | undefined, log?: Pick<DesktopLogSink, "record">): void {
  for (const request of requests ?? []) {
    try { log?.record("model.http", { operationRef, ...request }, request.httpStatus && request.httpStatus >= 400 ? "warn" : "info"); }
    catch { /* Diagnostic sinks do not own the operation. */ }
  }
}
