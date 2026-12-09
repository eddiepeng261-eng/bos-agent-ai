import type { ModelVerificationDiagnostics } from "../../shared/model-verification-diagnostics.js";
import { anthropicDeltaTypes, anthropicEventTypes, geminiFinishReasons, geminiBlockReasons, geminiSafetyCategories, responsesStatuses, responsesIncompleteReasons, responsesTerminalEvents, modelHttpAttemptSchema, type ModelHttpAttempt } from "../../shared/model-http-diagnostics.js";
function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
}

function finiteValue<T extends string>(value: unknown, allowed: readonly T[]): T | "other" {
  return typeof value === "string" && allowed.includes(value as T) ? value as T : "other";
}

function usage(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/** JSON responses and terminal SSE envelopes share status, incomplete details and usage. */
export function inspectResponsesResponse(data: unknown, facts: ModelHttpAttempt): void {
  const event = record(data), result = event.response ? record(event.response) : event;
  const terminal = finiteValue(event.type, responsesTerminalEvents);
  if (terminal !== "other") facts.responsesTerminalEvent = terminal;
  if (result.status != null) facts.responsesStatus = finiteValue(result.status, responsesStatuses);
  const reason = record(result.incomplete_details).reason;
  if (reason != null) facts.responsesIncompleteReason = finiteValue(reason, responsesIncompleteReasons);
  const counts = record(result.usage);
  const output = usage(counts.output_tokens), reasoning = usage(record(counts.output_tokens_details).reasoning_tokens);
  if (output !== undefined) facts.outputUsed = output;
  if (reasoning !== undefined) facts.reasoningUsed = reasoning;
  const hasRefusal = (parts: unknown) => Array.isArray(parts) && parts.some(part => record(part).type === "refusal");
  if (event.type === "response.refusal.delta" || event.type === "response.refusal.done" ||
    record(event.part).type === "refusal" || hasRefusal(record(event.item).content) ||
    (Array.isArray(result.output) && result.output.some(item => hasRefusal(record(item).content)))) {
    facts.responsesRefusal = true;
  }
}

/** Keep only protocol facts, including prompt blocks that have no candidates. */
export function inspectGeminiResponse(data: unknown, facts: ModelHttpAttempt): void {
  const result = record(data), feedback = record(result.promptFeedback), counts = record(result.usageMetadata);
  if (feedback.blockReason != null) facts.geminiBlockReason = finiteValue(feedback.blockReason, geminiBlockReasons);
  const blocked = (ratings: unknown) => {
    if (!Array.isArray(ratings)) return;
    for (const rating of ratings) {
      const entry = record(rating);
      if (entry.blocked !== true) continue;
      const category = finiteValue(entry.category, geminiSafetyCategories);
      facts.geminiBlockedCategories = [...new Set([...(facts.geminiBlockedCategories?.split(":") ?? []), category])].join(":");
    }
  };
  blocked(feedback.safetyRatings);
  if (Array.isArray(result.candidates)) for (const candidate of result.candidates) {
    const entry = record(candidate);
    if (entry.finishReason != null) {
      const reason = finiteValue(entry.finishReason, geminiFinishReasons);
      // A relay can return several candidates or disagree across chunks. Do not silently pick the last one.
      facts.geminiFinishReason = facts.geminiFinishReason && facts.geminiFinishReason !== reason ? "multiple" : reason;
    }
    blocked(entry.safetyRatings);
  }
  // Gemini reports visible candidate and thinking counts separately; do not invent a total.
  const output = usage(counts.candidatesTokenCount), reasoning = usage(counts.thoughtsTokenCount);
  if (output !== undefined) facts.outputUsed = output;
  if (reasoning !== undefined) facts.reasoningUsed = reasoning;
}

/** Aggregate a finite vocabulary per HTTP attempt; never log deltas or arbitrary type strings. */
export function inspectAnthropicResponse(data: unknown, facts: ModelHttpAttempt): void {
  const result = record(data), delta = record(result.delta);
  const append = (current: string | undefined, value: unknown, allowed: readonly string[]): string => {
    const type = typeof value === "string" && allowed.includes(value) ? value : "other";
    return [...new Set([...(current?.split(":") ?? []), type])].join(":");
  };
  if (result.type !== "message") facts.anthropicEvents = append(facts.anthropicEvents, result.type, anthropicEventTypes);
  if (result.type === "content_block_delta") facts.anthropicDeltas = append(facts.anthropicDeltas, delta.type, anthropicDeltaTypes);
  const stop = delta.stop_reason ?? result.stop_reason;
  if (stop != null) {
    const parsed = modelHttpAttemptSchema.shape.anthropicStopReason.safeParse(stop);
    facts.anthropicStopReason = parsed.success ? parsed.data : "other";
  }
  const used = record(result.usage).output_tokens ?? record(record(result.message).usage).output_tokens;
  if (typeof used === "number" && Number.isSafeInteger(used) && used >= 0) facts.outputUsed = used;
}

/** Google JSON responses and SSE frames share the same candidate content shape. */
export function hasGeminiVisibleText(value: unknown): boolean {
  const candidates = record(value).candidates;
  return Array.isArray(candidates) && candidates.some(candidate => {
    const parts = record(record(candidate).content).parts;
    return Array.isArray(parts) && parts.some(part => {
      const entry = record(part);
      return !entry.thought && typeof entry.text === "string" && entry.text.trim().length > 0;
    });
  });
}

export function inspectResponse(data: unknown, facts: Omit<ModelVerificationDiagnostics, "failure">): void {
  const object = (value: unknown): Record<string, unknown> =>
    typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
  const result = object(data);
  if (Array.isArray(result.choices)) for (const value of result.choices) {
    const choice = object(value), thinking = object(choice.delta).reasoning_content ?? object(choice.message).reasoning_content;
    if (typeof thinking === "string" && thinking.length > 0) facts.reasoning = true;
    const finish = choice.finish_reason;
    if (finish === "stop" || finish === "length" || finish === "content_filter" || finish === "tool_calls") facts.finish = finish;
  }
  if (object(result.delta).type === "thinking_delta" || result.type === "response.reasoning_summary_text.delta" ||
    (Array.isArray(result.candidates) && result.candidates.some(candidate => {
      const parts = object(object(candidate).content).parts;
      return Array.isArray(parts) && parts.some(part => object(part).thought === true);
    }))) facts.reasoning = true;
}
