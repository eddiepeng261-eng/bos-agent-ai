import { z } from "zod";
import { DIAGNOSTIC_ERROR_CODES, DIAGNOSTIC_ERROR_NAMES } from "./diagnostics-failure.js";

// Finite vocabularies only: never accept arbitrary error names/codes or headers.
export const transportErrorNames = ["Error", "TypeError", "AbortError", "TimeoutError", "FetchError", "SocketError"] as const;
export const transportErrorCodes = [
  "ECONNRESET", "ECONNREFUSED", "ECONNABORTED", "EPIPE", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN",
  "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_ABORTED", "UND_ERR_DESTROYED", "ERR_STREAM_PREMATURE_CLOSE", "ERR_STREAM_DESTROYED",
  "CERT_HAS_EXPIRED", "DEPTH_ZERO_SELF_SIGNED_CERT", "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
] as const;
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const chatCompletionFinishReasons = ["stop", "length", "tool_calls", "function_call", "content_filter", "other", "multiple"] as const;
const chatCompletionObservationSchema = z.strictObject({
  coverage: z.enum(["complete", "partial"]),
  text: z.boolean(),
  thinking: z.boolean(),
  toolCalls: z.boolean(),
  finish: z.enum(chatCompletionFinishReasons).optional(),
});
export type ChatCompletionObservation = z.infer<typeof chatCompletionObservationSchema>;

export const modelTransportSchema = z.object({
  stage: z.enum(["admission", "dispatch", "headers", "body"]),
  durationMs: count,
  headersMs: count.optional(),
  firstByteMs: count.optional(),
  lastByteAgoMs: count.optional(),
  maxChunkGapMs: count.optional(),
  writeBlockedMs: count.optional(),
  writeBlockedMaxMs: count.optional(),
  receivedBytes: count,
  chunkCount: count,
  upstreamStatus: z.number().int().min(100).max(599).optional(),
  mediaType: z.enum(["event_stream", "json", "other"]).optional(),
  chatCompletion: chatCompletionObservationSchema.optional(),
  termination: z.enum(["completed", "upstream_error", "client_disconnected", "request_timeout", "detached", "unknown"]).optional(),
  errorName: z.enum(transportErrorNames).optional(),
  errorCode: z.enum(transportErrorCodes).optional(),
  causeName: z.enum(transportErrorNames).optional(),
  causeCode: z.enum(transportErrorCodes).optional(),
  errorChain: z.array(z.strictObject({ name: z.enum(DIAGNOSTIC_ERROR_NAMES).optional(), code: z.enum(DIAGNOSTIC_ERROR_CODES).optional() }).refine(value => value.name !== undefined || value.code !== undefined)).max(5).optional(),
}).strict();
export type ModelTransportDiagnostics = Readonly<z.infer<typeof modelTransportSchema>>;
