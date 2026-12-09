import { modelRequestMetadata } from "./model-request-metadata.js";
import { recordModelHttpAttempts } from "./model-verification.js";
import type { CustomProviderInput } from "../../shared/auth-types.js";
import type { ModelOperationDiagnostics } from "../../shared/model-verification-diagnostics.js";
import { BUILTIN_API_PROVIDERS } from "../../shared/provider-catalog.js";
import { captureDiagnosticErrorChain, classifyDiagnosticFailure, isDiagnosticCancellation } from "../../shared/diagnostics-failure.js";
import type { DiagnosticsScope } from "../../shared/diagnostics.js";
import type { DesktopLogSink } from "../desktop-log.js";
import { OpenAiCompatibleCatalogError } from "../omp/openai-compatible-catalog.js";
import type { HostDiagnosticsAdapter } from "./host-adapter.js";
import { diagnosticsReference } from "./omp-adapter.js";

export type ModelDiagnostics = {
  host?: HostDiagnosticsAdapter;
  log?: Pick<DesktopLogSink, "record">;
  packaged?: boolean;
};

/** Match saved identities to gateway references; never publish model names or endpoints. */
export function modelOperationContext(action: ModelOperationDiagnostics["action"], input: Partial<CustomProviderInput>): ModelOperationDiagnostics {
  const builtin = Object.entries(BUILTIN_API_PROVIDERS).find(([id, entry]) =>
    input.providerId === id || (!input.providerId && input.baseUrl?.replace(/\/+$/, "") === entry.defaultBaseUrl.replace(/\/+$/, "") && input.api === entry.api));
  const provider = input.providerId ?? builtin?.[0];
  const api = input.api ?? builtin?.[1].api;
  return { action, ...(provider ? { providerRef: diagnosticsReference("provider", provider) } : {}),
    ...(input.model ? { modelRef: diagnosticsReference("model", JSON.stringify([provider ?? null, input.model])) } : {}),
    ...(api ? { api } : {}) };
}

/** Called at the failed operation, before its original exception leaves Main. */
export function recordModelOperationFailure(error: unknown, modelOperation: ModelOperationDiagnostics, operationId: string,
  diagnostics?: ModelDiagnostics, scope: DiagnosticsScope = {}): void {
  try {
    if (isDiagnosticCancellation(error)) return;
    if (error instanceof OpenAiCompatibleCatalogError) modelOperation = { ...modelOperation, ...(error.api ? { api: error.api } : {}), catalogError: error.code, ...(error.requests ? { requests: error.requests } : {}) };
    const classification = classifyDiagnosticFailure(error);
    const reasonCode = error instanceof OpenAiCompatibleCatalogError && !classification.httpStatus
      ? error.code === "timeout" ? "timeout" : error.code === "network" ? "network" : error.code === "upstream" ? "upstream" :
        error.code === "authorization" ? "unknown" : "invalid_request"
      : classification.reasonCode;
    const operationRef = scope.hostOperationId ?? diagnosticsReference("operation", operationId);
    const errorChain = captureDiagnosticErrorChain(error);
    try {
      diagnostics?.host?.recordRuntimeFailure({ ...scope, hostOperationId: operationRef }, {
        boundary: "model", outcome: "failed", ...classification, reasonCode, modelOperation: { ...modelOperation, requests: modelRequestMetadata(modelOperation.requests) },
        ...(errorChain.length ? { errorChain } : {}),
      });
    } catch { /* Recorder failure cannot prevent the independent PC log. */ }
    const { requests, ...operation } = modelOperation;
    try {
      diagnostics?.log?.record("model.operation", { operationRef, outcome: "failed", ...classification, reasonCode, ...operation,
        ...(diagnostics.packaged !== undefined ? { packaged: diagnostics.packaged } : {}) }, "error");
    } catch { /* The PC log is independently best-effort. */ }
    recordModelHttpAttempts(operationRef, requests, diagnostics?.log);
  } catch { /* Observability cannot replace the business failure. */ }
}
