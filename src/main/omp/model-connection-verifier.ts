import { modelOperationContext } from "../diagnostics/model-operation.js";
import type { CustomProviderInput } from "../../shared/auth-types.js";
import { isImageGeneratorModel } from "../../shared/image-model.js";
import { randomUUID } from "node:crypto";
import { captureDiagnosticErrorChain, type DiagnosticErrorFact } from "../../shared/diagnostics-failure.js";
import type { ModelVerificationDiagnostics, ModelOperationDiagnostics } from "../../shared/model-verification-diagnostics.js";
import { ConnectionVerificationError, httpErrorDetail } from "./model-verification-error.js";
import { normalizeOpenAiCompatibleBaseUrl } from "./custom-openai-compatible-store.js";
import { OpenAiCompatibleCatalogClient, OpenAiCompatibleCatalogError } from "./openai-compatible-catalog.js";
import {
  OFFICIAL_PROVIDERS,
  MORE_OFFICIAL_PROVIDERS,
} from "../../shared/provider-presets.js";
import {
  type OpenAiCompatibleCatalogFetch,
} from "./openai-compatible-network.js";
import { ModelVerificationTrace, type VerificationResult } from "./model-verification-trace.js";
import { geminiGenerationUrl } from "./gemini-generation-routing.js";
import { readVerificationResponse } from "./model-verification-response.js";

export { ConnectionVerificationError } from "./model-verification-error.js";

type Attempt = { id: string; controller: AbortController; committing: boolean };
type VerificationFacts = Omit<ModelVerificationDiagnostics, "failure"> & { httpStatus?: number };
export type VerificationFailure = { operationId: string; modelOperation?: ModelOperationDiagnostics; verification: ModelVerificationDiagnostics; httpStatus?: number; errorChain?: readonly DiagnosticErrorFact[] };
const prompt = "Reply with only OK.";

// Model directories often include embeddings, speech and image generators.
// Keep automatic probing conservative; custom/relay connections still supply their own model.
function isChatModel(id: string): boolean {
  const name = id.split("/").at(-1)!;
  return (
    !/(?:embed|rerank|image|audio|tts|transcri|realtime|live|computer-use|robotics)/i.test(
      name,
    ) &&
    /^(?:gpt-(?:\d|oss)|o[134](?:[-.]|$)|claude-|gemini-|gemma-|grok-|deepseek-|glm-|mimo-|kimi-|moonshot-|qwen|MiniMax-|devstral-|mistral-|codestral-|magistral-|ministral-|sonar|step-|doubao-|llama|meta-llama|phi-)/i.test(
      name,
    )
  );
}

/** A bounded connection check, with no Agent, tools, conversation or saved credential. */
export class ModelConnectionVerifier {
  private active?: Attempt;
  private readonly fetch?: OpenAiCompatibleCatalogFetch;
  private readonly timeoutMs: number;
  private readonly observeFailure?: (failure: VerificationFailure) => void;
  private readonly observeResult?: (result: VerificationResult) => void;

  constructor(
    options: { fetch?: OpenAiCompatibleCatalogFetch; timeoutMs?: number; observeFailure?: (failure: VerificationFailure) => void; observeResult?: (result: VerificationResult) => void } = {},
  ) {
    this.fetch = options.fetch;
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.observeFailure = options.observeFailure;
    this.observeResult = options.observeResult;
  }

  cancel(id?: string): void {
    if (
      this.active &&
      (!id || this.active.id === id) &&
      !this.active.committing
    )
      this.active.controller.abort(
        new ConnectionVerificationError("cancelled"),
      );
  }

  async connect<T>(
    id: string,
    input: CustomProviderInput,
    save: (
      commit: () => void,
      verifiedInput: CustomProviderInput,
    ) => Promise<T>,
    getSavedApiKey?: () => Promise<string | undefined>,
  ): Promise<T> {
    if (this.active?.committing) throw new ConnectionVerificationError("busy");
    this.cancel();
    const attempt: Attempt = {
      id,
      controller: new AbortController(),
      committing: false,
    };
    this.active = attempt;
    const { signal } = attempt.controller;
    const assertActive = () => {
      if (signal.aborted) throw signal.reason;
      if (this.active !== attempt)
        throw new ConnectionVerificationError("cancelled");
    };
    const timer = setTimeout(
      () =>
        attempt.controller.abort(new ConnectionVerificationError("timeout")),
      this.timeoutMs,
    );
    let rejectAbort!: (reason: unknown) => void;
    const aborted = new Promise<never>((_resolve, reject) => {
      rejectAbort = reject;
    });
    const onAbort = () => rejectAbort(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    let verified = false;
    const operationId = randomUUID();
    let modelOperation = modelOperationContext("connect", input);
    const facts: VerificationFacts = { phase: "resolve", api: input.api ?? "openai-completions" };
    const trace = new ModelVerificationTrace(this.timeoutMs);
    const fetch = trace.fetch(this.fetch);
    const observeResult = (outcome: VerificationResult["outcome"], failure?: ModelVerificationDiagnostics["failure"]) => {
      const { httpStatus: _httpStatus, ...verification } = facts;
      try { this.observeResult?.({ operationId, outcome, modelOperation, verification: { ...verification, ...(failure ? { failure } : {}) } }); } catch { /* Logging cannot alter the result. */ }
    };
    try {
      const verifiedInput = await Promise.race([
        (async () => {
          const apiKey = input.apiKey || await getSavedApiKey?.();
          assertActive();
          trace.configureEndpoint(input.baseUrl, apiKey ?? "");
          const resolved = await this.resolveInput({ ...input, apiKey }, signal, facts, fetch, trace);
          assertActive();
          modelOperation = modelOperationContext("connect", resolved);
          trace.configureEndpoint(resolved.baseUrl, resolved.apiKey ?? "", resolved.model);
          facts.phase = "probe";
          await this.probe(resolved, signal, facts, fetch, trace, code => { modelOperation = { ...modelOperation, serviceCode: code }; });
          return resolved;
        })(),
        aborted,
      ]);
      assertActive();
      verified = true;
      facts.phase = "save";
      clearTimeout(timer);
      const result = await save(() => {
        assertActive();
        // Once the short vault write begins it must complete atomically.
        attempt.committing = true;
      }, verifiedInput);
      Object.assign(facts, trace.finish());
      observeResult("succeeded");
      return result;
    } catch (error) {
      const cause = signal.aborted ? signal.reason : error;
      const failure = cause instanceof ConnectionVerificationError ? cause.code : verified ? "save" : "network";
      Object.assign(facts, trace.finish());
      observeResult(failure === "cancelled" ? "cancelled" : "failed", failure === "cancelled" ? undefined : failure);
      if (failure !== "cancelled") {
        const { httpStatus, ...verification } = facts;
        const errorChain = captureDiagnosticErrorChain(cause);
        try { this.observeFailure?.({ operationId, modelOperation, verification: { ...verification, failure },
          ...(httpStatus ? { httpStatus } : {}), ...(errorChain.length ? { errorChain } : {}) }); } catch { /* Diagnostics cannot change the result. */ }
      }
      // The observed boundary belongs to the caller's result: a stalled
      // connect and a stalled body need different user actions.
      const observedStage = facts.network?.stage;
      if (error instanceof ConnectionVerificationError)
        throw failure === "timeout" ? new ConnectionVerificationError(cause.code, cause.detail, observedStage) : error;
      if (signal.aborted) throw signal.reason;
      const nativeCode = (error as NodeJS.ErrnoException | undefined)?.code;
      const detail = !verified && typeof nativeCode === "string" && /^(?:E[A-Z0-9_]+|ERR_[A-Z0-9_]+)$/.test(nativeCode)
        ? nativeCode.slice(0, 80) : undefined;
      throw new ConnectionVerificationError(verified ? "save" : "network", detail, verified ? undefined : observedStage);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      if (this.active === attempt) this.active = undefined;
    }
  }

  /** Only known official endpoints can omit a model. Catalog success is not connection success. */
  private async resolveInput(
    input: CustomProviderInput,
    signal: AbortSignal,
    facts: VerificationFacts,
    fetch: OpenAiCompatibleCatalogFetch,
    trace: ModelVerificationTrace,
  ): Promise<CustomProviderInput> {
    if (input.model) return input;
    const provider = [...OFFICIAL_PROVIDERS, ...MORE_OFFICIAL_PROVIDERS].find(
      (item) =>
        item.defaultBaseUrl.replace(/\/+$/, "") ===
          input.baseUrl.replace(/\/+$/, "") && item.api === input.api,
    );
    if (
      !provider ||
      !input.apiKey ||
      /[\s\u0000]/u.test(input.apiKey) ||
      input.apiKey.length > 8192
    )
      throw new ConnectionVerificationError("invalid");

    let models;
    try {
      models = await new OpenAiCompatibleCatalogClient({
        fetch,
        observeBodyChunk: bytes => trace.chunk(bytes),
      }).fetchModels({
        baseUrl: provider.defaultBaseUrl,
        apiKey: input.apiKey,
        api: provider.api,
        signal,
      });
    } catch (error) {
      // Some providers do not offer /models, or grant generation without model-list access.
      // The subsequent generation request still must authenticate and produce visible text.
      if (signal.aborted) throw signal.reason;
      // Keep the bounded reason: two independent connections failing at the
      // same boundary is the strongest signal available for this class.
      if (error instanceof OpenAiCompatibleCatalogError) facts.catalog = error.code;
      models = [{ id: provider.defaultModel, name: provider.defaultModel }];
    }
    const chatModels = models.filter((item) => isChatModel(item.id));
    const imageModels = models
      .filter((item) => isImageGeneratorModel(item.id))
      .map((item) => ({ id: item.id, name: item.name }));
    const preferred = chatModels.find(
      (item) => item.id === provider.defaultModel,
    );
    const selected =
      preferred ??
      chatModels.sort((a, b) =>
        b.id.localeCompare(a.id, "en", { numeric: true }),
      )[0];
    if (!selected) throw new ConnectionVerificationError("model");
    return {
      ...input,
      model: selected.id,
      models: chatModels,
      ...(imageModels.length ? { imageModels } : {}),
    };
  }

  private async probe(
    input: CustomProviderInput,
    signal: AbortSignal,
    facts: VerificationFacts,
    fetch: OpenAiCompatibleCatalogFetch,
    trace: ModelVerificationTrace,
    observeServiceCode: (code: NonNullable<ModelOperationDiagnostics["serviceCode"]>) => void,
  ): Promise<void> {
    if (
      !input.apiKey ||
      /[\s\u0000]/u.test(input.apiKey) ||
      input.apiKey.length > 8192 ||
      !input.model
    )
      throw new ConnectionVerificationError("invalid");
    let url: URL;
    try {
      url = new URL(normalizeOpenAiCompatibleBaseUrl(input.baseUrl));
    } catch {
      throw new ConnectionVerificationError("invalid");
    }
    const path = url.pathname.replace(/\/+$/, "");
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
    };
    const api = input.api ?? "openai-completions";
    facts.api = api;
    const modelName = input.model.split("/").at(-1)!;
    const reasoning = /^(?:gpt-[56](?:[.-]|$)|o[134](?:[-.]|$))/.test(
      modelName,
    );
    // Share the budget across OpenAI protocols without sending OpenAI-only
    // reasoning controls to relayed models that may not support them.
    const outputBudget = reasoning ? 512 :
      /^(?:glm-[45](?:[.-]|$)|kimi-|MiniMax-M|qwen3|deepseek-(?:reasoner|v[34]))/i.test(modelName) ? 4096 : 64;
    let body: object;
    if (api === "anthropic-messages") {
      url.pathname = `${path.endsWith("/v1") ? path : `${path}/v1`}/messages`;
      headers["x-api-key"] = input.apiKey;
      headers["anthropic-version"] = "2023-06-01";
      body = {
        model: input.model,
        messages: [{ role: "user", content: prompt }],
        // Relayed thinking models need room before visible text; the probe
        // still cancels its response stream as soon as the first text arrives.
        max_tokens: 4096,
        stream: true,
      };
    } else if (api === "google-generative-ai") {
      try { url = geminiGenerationUrl(url, input.model, "streamGenerateContent"); }
      catch { throw new ConnectionVerificationError("invalid"); }
      url.searchParams.set("alt", "sse");
      headers["x-goog-api-key"] = input.apiKey;
      // Gemini 2.5 Pro cannot disable thinking; a 64-token total cap would
      // reject healthy connections before their first visible reply.
      const pro25 = /^gemini-2\.5-pro(?:-|$)/.test(input.model);
      const flash25 = /^gemini-2\.5-flash(?:-|$)/.test(input.model);
      body = {
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          maxOutputTokens: pro25 ? 256 : flash25 ? 64 : 4096,
          ...(pro25 || flash25
            ? { thinkingConfig: { thinkingBudget: pro25 ? 128 : 0 } }
            : {}),
        },
      };
    } else {
      headers.Authorization = `Bearer ${input.apiKey}`;
      url.pathname = `${path}/${api === "openai-responses" ? "responses" : "chat/completions"}`;
      body =
        api === "openai-responses"
          ? {
              model: input.model,
              input: [{ role: "user", content: prompt }],
              max_output_tokens: outputBudget,
              ...(reasoning ? { reasoning: { effort: "low" } } : {}),
              stream: true,
              store: false,
            }
          : {
              model: input.model,
              messages: [{ role: "user", content: prompt }],
              ...(reasoning
                ? { max_completion_tokens: outputBudget, reasoning_effort: "low" }
                : { max_tokens: outputBudget }),
              stream: true,
            };
    }
    const response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      redirect: "error",
      signal,
    });
    if (response.status >= 400 && response.status <= 599) facts.httpStatus = response.status;
    try {
      if (!response.ok) {
        const code =
          response.status === 401 || response.status === 403
            ? "authorization"
            : response.status === 404
              ? "model"
              : response.status === 429
                ? "capacity"
                : "upstream";
        throw new ConnectionVerificationError(code, await httpErrorDetail(response, input.apiKey, bytes => trace.chunk(bytes), observeServiceCode, (text, truncated, failed) => trace.response(text, truncated, failed)));
      }
      await readVerificationResponse(response, api, input.apiKey, facts, trace);
    } finally {
      await response.body?.cancel().catch(() => {});
    }
  }
}
