import { countPromptTokens, MIN_FITTED_OUTPUT_TOKENS, type StreamFn, type Tokenizer } from "@oh-my-pi/pi-agent-core";
import { AssistantMessageEventStream, type AssistantMessage, type Context, type Model, type SimpleStreamOptions } from "@oh-my-pi/pi-ai";

// Framing/tokenizer reserve, not a ceiling on the model's output capability.
const GOOGLE_CONTEXT_HEADROOM = 1024;

export function isGoogleRelay(model: Model): boolean {
  return model.api === "google-generative-ai" && model.provider.startsWith("bosagent-custom-");
}

/** Fit total output before Google's thinking mapping; leave the shared catalog intact. */
export function streamWithGoogleOutputBudget(
  base: StreamFn,
  model: Model,
  context: Context,
  options: SimpleStreamOptions,
  tokenizer: Tokenizer,
): ReturnType<StreamFn> {
  if (!isGoogleRelay(model) || options.signal?.aborted) return base(model, context, options);
  // models.yml explicitly marks a missing service limit. Ignore an unrelated
  // same-id catalog cap; Google accepts omission and uses its own default.
  const modelCap = model.omitMaxOutputTokens ? undefined : model.maxTokens ?? undefined;
  const requested = options.maxTokens ?? modelCap;
  const room = model.contextWindow
    ? Math.floor(model.contextWindow - countPromptTokens(context, tokenizer) - GOOGLE_CONTEXT_HEADROOM)
    : Number.POSITIVE_INFINITY;
  if (room < Math.min(requested ?? MIN_FITTED_OUTPUT_TOKENS, MIN_FITTED_OUTPUT_TOKENS)) {
    // A normal classified assistant error lets native session maintenance
    // compact/recover. Never send the fitter's minimum floor past the window.
    const stream = new AssistantMessageEventStream();
    const error: AssistantMessage = {
      role: "assistant", api: model.api, provider: model.provider, model: model.id,
      content: [], stopReason: "error", timestamp: Date.now(),
      errorMessage: `maximum context length is ${model.contextWindow} tokens; insufficient output budget after the local prompt estimate and safety margin`,
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    };
    stream.push({ type: "error", reason: "error", error });
    return stream;
  }
  const total = requested === undefined ? undefined : Math.min(requested, modelCap ?? requested, room);
  const requestModel = { ...model, maxTokens: total ?? null };
  return base(requestModel, context, { ...options, maxTokens: total });
}
