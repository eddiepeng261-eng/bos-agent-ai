import { z } from "zod";
import { modelHttpAttemptsSchema, modelHttpAttemptSchema } from "./model-http-diagnostics.js";

const milliseconds = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const verificationNetworkSchema = z.object({
  request: z.enum(["catalog", "probe"]),
  requestCount: z.number().int().positive(),
  transport: z.enum(["node_direct", "app_proxy_dispatcher", "custom"]),
  stage: z.enum(["dispatch", "connect", "tls", "headers", "connect_or_headers", "body"]),
  elapsedMs: milliseconds,
  dnsMs: milliseconds.optional(),
  tcpMs: milliseconds.optional(),
  tlsMs: milliseconds.optional(),
  headersMs: milliseconds.optional(),
  firstByteMs: milliseconds.optional(),
  lastByteMs: milliseconds.optional(),
  receivedBytes: z.number().int().nonnegative(),
  httpStatus: z.number().int().min(200).max(599).optional(),
}).strict();

export const modelVerificationDiagnosticsSchema = z.object({
  phase: z.enum(["resolve", "probe", "save"]),
  failure: z.enum(["authorization", "invalid", "network", "timeout", "model", "capacity", "upstream", "reply", "save", "busy", "active_session"]),
  api: z.enum(["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"]).optional(),
  response: z.enum(["no_body", "size_limit", "empty_stream", "invalid_stream", "invalid_json", "empty_json", "upstream_error"]).optional(),
  // A catalog miss is not fatal (generation may still work), so it must not
  // replace the failure; keep it as its own bounded fact.
  catalog: z.enum(["authorization", "invalid-catalog", "invalid-credential", "invalid-url", "network", "response-too-large", "timeout", "upstream"]).optional(),
  finish: z.enum(["stop", "length", "content_filter", "tool_calls"]).optional(),
  reasoning: z.boolean().optional(),
  elapsedMs: milliseconds.optional(),
  timeoutMs: milliseconds.optional(),
  network: verificationNetworkSchema.optional(),
  requests: modelHttpAttemptsSchema.optional(),
}).strict();
export type ModelVerificationDiagnostics = z.infer<typeof modelVerificationDiagnosticsSchema>;

// Only known service codes are retained; arbitrary provider strings stay private.
export const modelServiceCodeSchema = modelHttpAttemptSchema.shape.serviceCode.unwrap();
export type ModelServiceCode = z.infer<typeof modelServiceCodeSchema>;
export const modelOperationDiagnosticsSchema = z.object({
  action: z.enum(["fetch_catalog", "refresh_catalog", "connect", "select"]),
  stage: z.enum(["resolve", "retarget", "rpc"]).optional(),
  providerRef: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  modelRef: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  api: modelVerificationDiagnosticsSchema.shape.api,
  serviceCode: modelServiceCodeSchema.optional(),
  catalogError: modelVerificationDiagnosticsSchema.shape.catalog,
  requests: modelHttpAttemptsSchema.optional(),
  elapsedMs: milliseconds.optional(),
}).strict();
export type ModelOperationDiagnostics = z.infer<typeof modelOperationDiagnosticsSchema>;
