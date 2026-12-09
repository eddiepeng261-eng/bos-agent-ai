import { z } from "zod";
import { isModelDiagnosticEndpoint } from "./model-diagnostic-endpoint.js";

export const anthropicEventTypes = ["message_start", "content_block_start", "content_block_delta", "content_block_stop", "message_delta", "message_stop", "ping", "error", "other"] as const;
export const anthropicDeltaTypes = ["thinking_delta", "signature_delta", "text_delta", "input_json_delta", "other"] as const;
export const geminiFinishReasons = ["FINISH_REASON_UNSPECIFIED", "STOP", "MAX_TOKENS", "SAFETY", "RECITATION", "LANGUAGE", "OTHER", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "MALFORMED_FUNCTION_CALL", "MALFORMED_RESPONSE", "IMAGE_SAFETY", "IMAGE_PROHIBITED_CONTENT", "IMAGE_RECITATION", "IMAGE_OTHER", "UNEXPECTED_TOOL_CALL", "NO_IMAGE"] as const;
export const geminiBlockReasons = ["BLOCK_REASON_UNSPECIFIED", "SAFETY", "OTHER", "BLOCKLIST", "PROHIBITED_CONTENT", "IMAGE_SAFETY"] as const;
export const geminiSafetyCategories = ["HARM_CATEGORY_HARASSMENT", "HARM_CATEGORY_HATE_SPEECH", "HARM_CATEGORY_SEXUALLY_EXPLICIT", "HARM_CATEGORY_DANGEROUS_CONTENT", "HARM_CATEGORY_CIVIC_INTEGRITY", "other"] as const;
export const responsesStatuses = ["completed", "failed", "in_progress", "cancelled", "queued", "incomplete"] as const;
export const responsesIncompleteReasons = ["max_output_tokens", "content_filter"] as const;
export const responsesTerminalEvents = ["response.completed", "response.failed", "response.incomplete", "response.cancelled"] as const;
const typeList = (allowed: readonly string[]) => z.string().max(256).refine(value => {
  const types = value.split(":");
  return types.every(type => allowed.includes(type)) && new Set(types).size === types.length;
});
const tokenCount = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

/** Endpoints are credential-sanitized; arbitrary service text is never accepted. */
export const modelHttpAttemptSchema = z.object({
  ordinal: z.number().int().min(1).max(4),
  method: z.enum(["GET", "POST", "other"]),
  baseEndpoint: z.string().max(2048).refine(isModelDiagnosticEndpoint).optional(),
  requestEndpoint: z.string().max(2048).refine(isModelDiagnosticEndpoint).optional(),
  modelId: z.string().regex(/^[A-Za-z0-9._:/-]{1,200}$/).optional(),
  endpointOmitted: z.boolean().optional(),
  originRef: z.string().regex(/^[a-f0-9]{64}$/),
  route: z.enum(["models", "chat_completions", "responses", "messages", "generate_content", "stream_generate_content", "other"]),
  version: z.enum(["v1", "v1beta", "v3", "none", "multiple"]),
  prefix: z.enum(["root", "api_plan", "custom"]),
  extraSegments: z.number().int().nonnegative().max(1000),
  queryPresent: z.boolean(),
  authScheme: z.enum(["bearer", "x_api_key", "x_goog_api_key", "query_key", "none"]),
  streaming: z.boolean(),
  elapsedMs: z.number().int().nonnegative(),
  httpStatus: z.number().int().min(200).max(599).optional(),
  media: z.enum(["json", "sse", "html", "text", "other", "missing"]).optional(),
  outputLimit: tokenCount.optional(),
  outputUsed: tokenCount.optional(),
  reasoningUsed: tokenCount.optional(),
  geminiFinishReason: z.enum([...geminiFinishReasons, "other", "multiple"]).optional(),
  geminiBlockReason: z.enum([...geminiBlockReasons, "other"]).optional(),
  geminiBlockedCategories: typeList(geminiSafetyCategories).optional(),
  responsesStatus: z.enum([...responsesStatuses, "other"]).optional(),
  responsesIncompleteReason: z.enum([...responsesIncompleteReasons, "other"]).optional(),
  responsesTerminalEvent: z.enum(responsesTerminalEvents).optional(),
  responsesRefusal: z.boolean().optional(),
  anthropicStopReason: z.enum(["end_turn", "max_tokens", "stop_sequence", "tool_use", "pause_turn", "refusal", "model_context_window_exceeded", "other"]).optional(),
  anthropicEvents: typeList(anthropicEventTypes).optional(),
  anthropicDeltas: typeList(anthropicDeltaTypes).optional(),
  upstreamRequestHeader: z.enum(["request-id", "x-request-id", "x-amzn-requestid"]).optional(),
  upstreamRequestRef: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  bodyFormat: z.enum(["json", "html", "text", "empty"]).optional(),
  bodyTruncated: z.boolean().optional(),
  bodyReadFailed: z.boolean().optional(),
  errorHint: z.enum(["model_not_found", "method_not_supported", "route_not_found", "credential_rejected", "permission_denied", "quota_exceeded", "unknown"]).optional(),
  serviceCode: z.enum(["invalid_api_key", "authentication_error", "permission_denied", "permission_error", "model_not_found", "unsupported_model", "invalid_request_error", "rate_limit_exceeded", "rate_limit_error", "insufficient_quota", "insufficient_balance", "server_error", "overloaded_error", "PERMISSION_DENIED", "UNAUTHENTICATED", "NOT_FOUND", "INVALID_ARGUMENT", "RESOURCE_EXHAUSTED", "UNAVAILABLE", "INTERNAL"]).optional(),
  catalogIssue: z.enum(["invalid_json", "invalid_root", "missing_collection", "empty_collection", "no_valid_models", "too_many_models"]).optional(),
  entryCount: z.number().int().nonnegative().max(1_000_000).optional(),
  validCount: z.number().int().nonnegative().max(1_000_000).optional(),
}).strict();
export type ModelHttpAttempt = z.infer<typeof modelHttpAttemptSchema>;
export const modelHttpAttemptsSchema = z.array(modelHttpAttemptSchema).max(4);
