import { z } from "zod";
import { ompEmptyReplyRetryExhausted, type OmpServerFrame } from "./omp-protocol.js";
import { captureDiagnosticErrorChain, classifyDiagnosticFailure, isDiagnosticCancellation, type DiagnosticFailureClassification } from "./diagnostics-failure.js";
import { captureToolFailure, captureToolInvocation, toolFailureReason, type DiagnosticToolFailure, type DiagnosticToolInvocation } from './diagnostics-tool-failure.js';

// Native references are transport-local, not safe persisted identifiers. The
// diagnostics adapter maps them before recording; no body/path enters this DTO.
const referencePattern = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/;
const reference = z.string().min(1).max(200).regex(referencePattern);
function referenceOf(value: unknown): string | undefined {
  return typeof value === "string" && value.length <= 200 && referencePattern.test(value) ? value : undefined;
}
export const ompOriginContextSchema = z.strictObject({
  runId: reference.optional(), queueId: reference.optional(), hostOperationId: reference.optional(), jobId: reference.optional(),
});
export type OmpOriginContext = z.infer<typeof ompOriginContextSchema>;
export const ompInputCauseSchema = z.strictObject({
  trigger: z.enum(["rpc", "background"]), rpcId: reference.optional(), runId: reference.optional(),
  queueId: reference.optional(), hostOperationId: reference.optional(), causeExecutionId: reference.optional(),
  causeToolCallId: reference.optional(), jobId: reference.optional(),
});
export type OmpInputCause = Readonly<z.infer<typeof ompInputCauseSchema>>;
export const ompNativeSourceSchema = z.strictObject({
  version: z.literal(1), executionId: reference, trigger: z.enum(["rpc", "background"]),
  rpcId: reference.optional(), runId: reference.optional(), queueId: reference.optional(),
  hostOperationId: reference.optional(), causeExecutionId: reference.optional(), causeToolCallId: reference.optional(),
  jobId: reference.optional(),
});
export type OmpNativeSource = Readonly<z.infer<typeof ompNativeSourceSchema>>;
const nativeInputCausesSchema = z.array(ompInputCauseSchema).max(64);
export const ompProvenanceFactSchema = z.strictObject({
  type: z.literal("bosagent_provenance"), version: z.literal(1),
  kind: z.enum(["execution", "input_consumed", "history_append", "execution_input", "execution_end"]), source: ompNativeSourceSchema,
  messageId: reference.optional(), entryId: reference.optional(), nativeSessionId: reference.optional(),
  role: z.enum(["user", "assistant", "toolResult", "custom"]).optional(),
  inputCause: ompInputCauseSchema.optional(), phase: z.literal("consumed").optional(),
  inputCount: z.number().int().nonnegative().optional(), inputCausesComplete: z.boolean().optional(),
  bosagentInputCauses: nativeInputCausesSchema.optional(),
}).superRefine((fact, context) => {
  if (fact.kind === "history_append" && (!fact.messageId || !fact.entryId || !fact.nativeSessionId || !fact.role))
    context.addIssue({ code: "custom", message: "history append requires native message, entry, session and role" });
  if ((fact.kind === "input_consumed" && (!fact.messageId || !fact.inputCause)) ||
      (fact.kind === "execution_input" && (!fact.inputCause || !fact.messageId)) ||
      (fact.kind === "execution_end" && (fact.inputCount === undefined || fact.inputCausesComplete === undefined)))
    context.addIssue({ code: "custom", message: "execution input/end requires explicit cause or coverage" });
});
export type OmpProvenanceFact = Readonly<z.infer<typeof ompProvenanceFactSchema>>;
export type OmpInputRef = Readonly<{ inputSeq: number; source?: OmpNativeSource; inputCause?: OmpInputCause; inputCauses?: readonly OmpInputCause[] }>;
export type OmpRuntimeOrigin = Readonly<{
  processGeneration: string; inputSeq: number; source?: OmpNativeSource; inputCause?: OmpInputCause; inputCauses?: readonly OmpInputCause[];
}>;

export function ompRuntimeOrigin(processGeneration: string, input: OmpInputRef): OmpRuntimeOrigin {
  return {
    processGeneration, inputSeq: input.inputSeq,
    ...(input.source ? { source: input.source } : {}),
    ...(input.inputCause ? { inputCause: input.inputCause } : {}),
    ...(input.inputCauses ? { inputCauses: input.inputCauses } : {}),
  };
}

export type OmpFrameObservation = Readonly<{
  inputSeq: number;
  frameType: "response" | "provenance" | "message" | "tool" | "activity" | "settled" | "prompt_result" | "other";
  sourceStatus: "explicit" | "absent" | "invalid";
  source?: OmpNativeSource; fact?: OmpProvenanceFact;
  inputCause?: OmpInputCause; inputCauses?: readonly OmpInputCause[];
  rpcId?: string; messageId?: string; toolCallId?: string;
  phase?: "start" | "update" | "end";
  toolInvocation?: DiagnosticToolInvocation;
  gap?: "limit" | "absent"; gapCount?: number;
  failure?: DiagnosticFailureClassification & Readonly<{ boundary: "model" | "tool" | "transport" | "process"; tool?: DiagnosticToolFailure }>;
}>;

export function observeOmpFrame(frame: OmpServerFrame, inputSeq: number, sources?: Map<string, OmpNativeSource>): OmpFrameObservation {
  let frameType: OmpFrameObservation["frameType"] = "other";
  let phase: OmpFrameObservation["phase"];
  if (frame.type === "response") frameType = "response";
  else if (frame.type === "bosagent_provenance") frameType = "provenance";
  else if (frame.type === "message_start" || frame.type === "message_update" || frame.type === "message_end") {
    frameType = "message"; phase = frame.type === "message_start" ? "start" : frame.type === "message_end" ? "end" : "update";
  } else if (frame.type === "tool_execution_start" || frame.type === "tool_execution_update" || frame.type === "tool_execution_end") {
    frameType = "tool"; phase = frame.type === "tool_execution_start" ? "start" : frame.type === "tool_execution_end" ? "end" : "update";
  } else if (frame.type === "agent_start" || frame.type === "agent_end") frameType = "activity";
  else if (frame.type === "session_settled") frameType = "settled";
  else if (frame.type === "prompt_result") frameType = "prompt_result";
  const rawSource = frameType === "provenance" ? frame.source : frame.bosagentSource;
  let source: OmpNativeSource | undefined;
  if (rawSource && typeof rawSource === "object" && !Array.isArray(rawSource)) {
    const raw = rawSource as Record<string, unknown>;
    const cached = typeof raw.executionId === "string" ? sources?.get(raw.executionId) : undefined;
    if (cached) {
      // A cached execution cannot be rebound; validate changed/extra fields
      // without parsing/copying a complete source object on every token.
      let equal = true;
      for (const key in raw) if (!(key in cached) || raw[key] !== Reflect.get(cached, key)) { equal = false; break; }
      for (const key in cached) if (Reflect.get(cached, key) !== raw[key]) { equal = false; break; }
      if (equal) source = cached;
    } else {
      const parsed = ompNativeSourceSchema.safeParse(raw);
      if (parsed.success) {
        source = parsed.data;
        if (sources) {
          if (sources.size >= 4096) { const oldest = sources.keys().next().value; if (oldest !== undefined) sources.delete(oldest); }
          sources.set(source.executionId, source);
        }
      }
    }
  }
  const fact = frameType === "provenance" ? ompProvenanceFactSchema.safeParse(frame) : undefined;
  const causes = frame.bosagentInputCauses === undefined ? undefined : nativeInputCausesSchema.safeParse(frame.bosagentInputCauses);
  const inputCause = frame.bosagentInputCause === undefined ? undefined : ompInputCauseSchema.safeParse(frame.bosagentInputCause);
  const rpcId = frameType === "response" || frameType === "prompt_result" ? referenceOf(frame.id) : undefined;
  const messageId = frameType === "message" ? referenceOf(frame.messageId) : undefined;
  // Provider call IDs can contain pipes/slashes. They are only used for joining
  // this transport's tools and are hashed before persistence, never logged raw.
  const toolCallId = frameType === "tool" && typeof frame.toolCallId === 'string' &&
    frame.toolCallId.length > 0 && frame.toolCallId.length <= 200 && !/[\0\r\n]/.test(frame.toolCallId) ? frame.toolCallId : undefined;
  const overflow = frame.bosagentCauseOverflow;
  const gapCount = typeof overflow === "number" && Number.isSafeInteger(overflow) && overflow > 0 ? overflow : undefined;
  const gap = gapCount || frame.bosagentIdentityGap === "open-message-limit" ? "limit" :
    frame.bosagentIdentityGap === "input-cause-unavailable" || (causes && !causes.success) || (inputCause && !inputCause.success) ? "absent" : undefined;
  let failure: OmpFrameObservation["failure"];
  // Terminal flags are native facts. Never infer failure from a body, nor read
  // arbitrary frame content to construct diagnostic metadata.
  const message = frame.message && typeof frame.message === "object" ? frame.message as Record<string, unknown> : undefined;
  const error = frame.type === "message_end" ? message?.errorMessage ?? message?.error
    : frame.type === "tool_execution_end" ? frame.error ?? frame.result : frame.error;
  const boundary = frame.type === "prompt_result" && frame.status === "error" ? "model"
    : frame.type === "message_end" && message?.role === "assistant" && message.stopReason === "error" ? "model"
    : frame.type === "tool_execution_end" && frame.isError === true ? "tool"
    : frame.type === "response" && frame.success === false ? "transport" : undefined;
  if (ompEmptyReplyRetryExhausted(frame)) {
    failure = { boundary: "model", reasonCode: "empty_reply" };
  } else if (boundary && !isDiagnosticCancellation(error)) {
    const classification = classifyDiagnosticFailure(error);
    const errorChain = captureDiagnosticErrorChain(error);
    const tool = boundary === 'tool' ? captureToolFailure(frame.toolName, frame.result, frame.error) : undefined;
    failure = { boundary, ...classification,
      ...(errorChain.length ? { errorChain } : {}),
      ...(tool ? { tool, ...(tool.httpStatus ? { httpStatus: tool.httpStatus } : {}), reasonCode: classification.reasonCode === 'unknown' ? toolFailureReason(tool) : classification.reasonCode } : {}) };
  }
  return {
    inputSeq, frameType, sourceStatus: source ? "explicit" : rawSource === undefined ? "absent" : "invalid",
    ...(source ? { source } : {}),
    ...(source && fact?.success ? { fact: fact.data } : {}),
    ...(causes?.success ? { inputCauses: causes.data } : {}),
    ...(inputCause?.success ? { inputCause: inputCause.data } : {}),
    ...(rpcId ? { rpcId } : {}),
    ...(messageId ? { messageId } : {}),
    ...(toolCallId ? { toolCallId } : {}),
    ...(frameType === 'tool' && phase === 'start' ? { toolInvocation: captureToolInvocation(frame.toolName, frame.args) } : {}),
    ...(phase ? { phase } : {}),
    ...(gap ? { gap, gapCount: gapCount ?? 1 } : {}),
    ...(failure ? { failure } : {}),
  };
}
