import type { ModelHttpAttempt } from "../../shared/model-http-diagnostics.js";
import { requestFacts, responseFacts, responseMedia, responseRequestReference } from "./model-http-facts.js";
import { inspectAnthropicResponse, inspectGeminiResponse, inspectResponsesResponse } from "./model-verification-content.js";
import type { ModelVerificationDiagnostics, ModelOperationDiagnostics } from "../../shared/model-verification-diagnostics.js";
import { createModelVerificationFetch, type OpenAiCompatibleCatalogFetch, type ProviderNetworkObservation } from "./openai-compatible-network.js";

type Network = NonNullable<ModelVerificationDiagnostics["network"]>;
export type VerificationResult = {
  operationId: string;
  modelOperation?: ModelOperationDiagnostics;
  outcome: "succeeded" | "failed" | "cancelled";
  verification: Omit<ModelVerificationDiagnostics, "failure"> & { failure?: ModelVerificationDiagnostics["failure"] };
};

/** Per-attempt facts and credential-sanitized endpoints; no bodies or credentials. */
export class ModelVerificationTrace {
  private readonly started = performance.now();
  private requestStarted = this.started;
  private network?: Network;
  private count = 0;
  private readonly requests: ModelHttpAttempt[] = [];
  private closed = false;
  private endpoint?: { baseUrl: string; credential: string; model?: string };

  configureEndpoint(baseUrl: string, credential: string, model?: string): void { this.endpoint = { baseUrl, credential, model }; }
  constructor(private readonly timeoutMs: number) {}

  fetch(custom?: OpenAiCompatibleCatalogFetch): OpenAiCompatibleCatalogFetch {
    return async (input, init) => {
      if (this.closed) return (custom ?? createModelVerificationFetch())(input, init);
      const started = performance.now();
      this.requestStarted = started;
      const network: Network = {
        request: init?.method === "POST" ? "probe" : "catalog", requestCount: ++this.count,
        transport: "custom", stage: "dispatch", elapsedMs: 0, receivedBytes: 0,
      };
      this.network = network;
      const request = requestFacts(input instanceof Request ? input.url : input, init, Math.min(this.count, 4), this.endpoint);
      if (this.requests.length < 4) this.requests.push(request);
      const observe = (fact: ProviderNetworkObservation) => {
        if (!this.closed && this.network === network) Object.assign(network, fact);
      };
      let response: Response;
      try { response = await (custom ?? createModelVerificationFetch(observe))(input, init); }
      finally { if (!this.closed) request.elapsedMs = Math.max(0, Math.round(performance.now() - started)); }
      if (!this.closed && this.network === network) {
        network.stage = "body";
        network.headersMs = Math.max(0, Math.round(performance.now() - started));
        network.httpStatus = response.status;
        Object.assign(request, { httpStatus: response.status, media: responseMedia(response), ...responseRequestReference(response) });
      }
      return response;
    };
  }

  response(text: string, truncated = false, bodyReadFailed = false): void {
    this.annotate({ ...responseFacts(text, truncated), bodyReadFailed });
  }

  protocolResponse(api: ModelVerificationDiagnostics["api"], data: unknown): void {
    const request = this.requests.at(-1);
    if (this.closed || !request) return;
    if (api === "anthropic-messages") inspectAnthropicResponse(data, request);
    if (api === "google-generative-ai") inspectGeminiResponse(data, request);
    if (api === "openai-responses") inspectResponsesResponse(data, request);
  }

  annotate(facts: Partial<ModelHttpAttempt>): void {
    const request = this.requests.at(-1);
    if (!this.closed && request) Object.assign(request, facts, { elapsedMs: Math.max(0, Math.round(performance.now() - this.requestStarted)) });
  }

  chunk(bytes: number): void {
    if (this.closed || !this.network || !bytes) return;
    const elapsed = Math.max(0, Math.round(performance.now() - this.requestStarted));
    this.network.firstByteMs ??= elapsed;
    this.network.lastByteMs = elapsed;
    this.network.receivedBytes += bytes;
  }

  finish(): Pick<ModelVerificationDiagnostics, "elapsedMs" | "timeoutMs" | "network" | "requests"> {
    this.annotate({});
    this.closed = true;
    this.endpoint = undefined;
    const now = performance.now();
    return {
      requests: this.requests.map(request => ({ ...request })),
      elapsedMs: Math.max(0, Math.round(now - this.started)), timeoutMs: this.timeoutMs,
      ...(this.network ? { network: { ...this.network, elapsedMs: Math.max(0, Math.round(now - this.requestStarted)) } } : {}),
    };
  }
}
