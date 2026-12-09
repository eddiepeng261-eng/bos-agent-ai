import { z } from "zod";
import { modelHttpAttemptSchema } from "./model-http-diagnostics.js";
import { modelOperationDiagnosticsSchema, modelVerificationDiagnosticsSchema } from "./model-verification-diagnostics.js";

/** Allowlist imported desktop rows; extra keys (including arbitrary text) are discarded. */
export const modelConnectionLogSchema = z.object({
  timestamp: z.string().datetime(),
  event: z.enum(["model.verification", "model.operation", "model.http"]),
  operationRef: z.string().regex(/^[a-f0-9]{64}$/),
  outcome: z.enum(["succeeded", "failed", "cancelled"]).optional(),
  action: modelOperationDiagnosticsSchema.shape.action.optional(),
  api: modelOperationDiagnosticsSchema.shape.api,
  modelRef: modelOperationDiagnosticsSchema.shape.modelRef,
  providerRef: modelOperationDiagnosticsSchema.shape.providerRef,
  phase: modelVerificationDiagnosticsSchema.shape.phase.optional(),
  failure: modelVerificationDiagnosticsSchema.shape.failure.optional(),
  catalogError: modelOperationDiagnosticsSchema.shape.catalogError,
  serviceCode: modelOperationDiagnosticsSchema.shape.serviceCode,
  httpStatus: modelHttpAttemptSchema.shape.httpStatus,
  reasonCode: z.enum(["authentication", "permission", "not_found", "invalid_request", "network", "timeout", "upstream", "rate_limit", "quota", "unknown"]).optional(),
});
export type ModelConnectionLogRow = z.infer<typeof modelConnectionLogSchema> & {
  reference: string;
  request?: z.infer<typeof modelHttpAttemptSchema>;
};
export interface ModelConnectionLogSummary {
  readonly scope: "application_logs_not_session_attributed";
  readonly rows: readonly ModelConnectionLogRow[];
  readonly failedOperations: number;
  readonly omittedRows: number;
  readonly invalidRows: number;
  readonly limitations: readonly string[];
}
