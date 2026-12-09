import type { ModelHttpAttempt } from "../../shared/model-http-diagnostics.js";
import { ModelVerificationTrace } from "./model-verification-trace.js";
import { httpErrorDetail } from "./model-verification-error.js";
import { ompCatalogModelSchema, type OmpCatalogModel } from "../../shared/omp-connections.js";
import { normalizeOpenAiCompatibleBaseUrl } from "./custom-openai-compatible-store.js";
import {
  createOpenAiCompatibleFetch,
  type OpenAiCompatibleCatalogFetch,
} from "./openai-compatible-network.js";
import type { LookupFunction } from "node:net";
import { AUTH_APIS } from "../../shared/auth-types.js";
import { imageCapabilityFromCatalogEntry, type ImageCapability } from "./model-image-capability.js";

type CatalogApi = (typeof AUTH_APIS)[number];

const defaultTimeoutMs = 10_000;
const defaultMaxResponseBytes = 1_048_576;
const maxCatalogModels = 500;

export type OpenAiCompatibleCatalogErrorCode =
  | "authorization"
  | "invalid-catalog"
  | "invalid-credential"
  | "invalid-url"
  | "network"
  | "response-too-large"
  | "timeout"
  | "upstream";

export class OpenAiCompatibleCatalogError extends Error {
  requests?: ModelHttpAttempt[];
  constructor(readonly code: OpenAiCompatibleCatalogErrorCode, readonly httpStatus?: number, readonly api?: CatalogApi) {
    super(catalogErrorMessage(code, httpStatus));
    this.name = "OpenAiCompatibleCatalogError";
  }
}

function catalogErrorMessage(code: OpenAiCompatibleCatalogErrorCode, status?: number): string {
  switch (code) {
    case "authorization": return `API Key 无效，或无权读取模型列表${status ? `（HTTP ${status}）` : ""}。`;
    case "invalid-catalog": return "模型服务返回的模型目录无效。";
    case "invalid-credential": return "API Key 无效，请检查输入内容。";
    case "invalid-url": return "服务地址必须是无嵌入凭据的有效 HTTP(S) URL。";
    case "network": return "无法连接模型服务，请检查网络和服务地址。";
    case "response-too-large": return "模型目录响应过大，无法安全读取。";
    case "timeout": return "读取模型目录超时，请稍后重试。";
    case "upstream": return `模型目录请求失败${status === undefined ? "。" : `（HTTP ${status}）。`}`;
  }
}

export interface OpenAiCompatibleCatalogClientOptions {
  fetch?: OpenAiCompatibleCatalogFetch;
  lookup?: LookupFunction;
  timeoutMs?: number;
  maxResponseBytes?: number;
  observeBodyChunk?: (bytes: number) => void;
}

export class OpenAiCompatibleCatalogClient {
  private readonly fetchImplementation: OpenAiCompatibleCatalogFetch;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;
  private readonly observeBodyChunk?: (bytes: number) => void;

  constructor(options: OpenAiCompatibleCatalogClientOptions = {}) {
    this.fetchImplementation = options.fetch ?? createOpenAiCompatibleFetch(options.lookup);
    this.timeoutMs = validPositiveInteger(options.timeoutMs ?? defaultTimeoutMs, "timeout");
    this.maxResponseBytes = validPositiveInteger(options.maxResponseBytes ?? defaultMaxResponseBytes, "response size");
    this.observeBodyChunk = options.observeBodyChunk;
  }

  async fetchModels(
    input: { baseUrl: string; apiKey: string; api?: CatalogApi; signal?: AbortSignal },
    observeImageCapability?: (modelId: string, capability: ImageCapability) => void,
  ): Promise<OmpCatalogModel[]> {
    let normalizedBaseUrl: string;
    try {
      normalizedBaseUrl = normalizeOpenAiCompatibleBaseUrl(input.baseUrl);
    } catch {
      throw new OpenAiCompatibleCatalogError("invalid-url");
    }
    let credential = validCredential(input.apiKey);
    const api = input.api ?? "openai-completions";
    if (!AUTH_APIS.includes(api)) throw new OpenAiCompatibleCatalogError("invalid-catalog");
    const controller = new AbortController();
    const signal = input.signal ? AbortSignal.any([input.signal, controller.signal]) : controller.signal;
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    const trace = new ModelVerificationTrace(this.timeoutMs);
    trace.configureEndpoint(normalizedBaseUrl, credential);
    const fetch = trace.fetch(this.fetchImplementation);
    try {
      const requestUrl = new URL(normalizedBaseUrl);
      const path = requestUrl.pathname.replace(/\/+$/, "");
      requestUrl.pathname = `${path}/models`;
      const headers: Record<string, string> = { Accept: "application/json" };
      if (api === "anthropic-messages") {
        if (!path.endsWith("/v1")) requestUrl.pathname = `${path === "/" ? "" : path}/v1/models`;
        headers["x-api-key"] = credential;
        headers["anthropic-version"] = "2023-06-01";
      } else if (api === "google-generative-ai") {
        if (!path.endsWith("/v1beta")) requestUrl.pathname = `${path === "/" ? "" : path}/v1beta/models`;
        requestUrl.searchParams.set("key", credential);
      } else headers.Authorization = `Bearer ${credential}`;
      let response = await fetch(requestUrl, {
        method: "GET",
        headers,
        redirect: "error",
        signal,
      });
      let inspected: Response | undefined;
      const inspectError = async () => {
        if (inspected === response) return;
        await httpErrorDetail(response, credential, this.observeBodyChunk, undefined, (text, truncated, failed) => trace.response(text, truncated, failed));
        inspected = response;
      };
      if (response.status === 404 && !signal.aborted) {
        await inspectError();
        const altUrl = new URL(requestUrl.toString());
        if (path.endsWith("/v1")) {
          altUrl.pathname = `${path.slice(0, -3)}/models`.replace(/\/+/g, "/") || "/models";
        } else if (path === "" || path === "/") {
          altUrl.pathname = "/v1/models";
        }
        if (altUrl.pathname !== requestUrl.pathname) {
          const retry = await fetch(altUrl, {
            method: "GET",
            headers,
            redirect: "error",
            signal,
          });
          // Preserve the status and error body of the route actually reached.
          response = retry;
        }
      }
      if (!response.ok) {
        await inspectError();
        if (response.status === 401 || response.status === 403) throw new OpenAiCompatibleCatalogError("authorization", response.status, api);
        throw new OpenAiCompatibleCatalogError("upstream", response.status, api);
      }
      const declaredLength = response.headers.get("content-length");
      if (declaredLength && /^\d+$/.test(declaredLength) && Number(declaredLength) > this.maxResponseBytes) {
        await cancelResponse(response);
        throw new OpenAiCompatibleCatalogError("response-too-large");
      }
      return projectCatalog(await readLimitedResponse(response, this.maxResponseBytes, this.observeBodyChunk), api, facts => trace.annotate(facts), observeImageCapability);
    } catch (error) {
      if (input.signal?.aborted) throw input.signal.reason;
      const failure = error instanceof OpenAiCompatibleCatalogError ? error
        : new OpenAiCompatibleCatalogError(controller.signal.aborted ? "timeout" : "network", undefined, api);
      const withApi = failure.api ? failure : new OpenAiCompatibleCatalogError(failure.code, failure.httpStatus, api);
      withApi.requests = trace.finish().requests;
      throw withApi;
    } finally {
      trace.finish();
      clearTimeout(timeout);
      credential = "";
    }
  }
}

async function cancelResponse(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

function validPositiveInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`OpenAI Compatible catalog ${name} must be a positive integer`);
  return value;
}

function validCredential(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 8192 || /[\s\u0000]/u.test(value)) {
    throw new OpenAiCompatibleCatalogError("invalid-credential");
  }
  return value;
}

export async function readLimitedResponse(response: Response, maxBytes: number, observeBodyChunk?: (bytes: number) => void): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) {
    const text = await response.text();
    try { observeBodyChunk?.(new TextEncoder().encode(text).byteLength); } catch { /* Observability is best-effort. */ }
    if (new TextEncoder().encode(text).byteLength > maxBytes) throw new OpenAiCompatibleCatalogError("response-too-large");
    return text;
  }
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      try { observeBodyChunk?.(value.byteLength); } catch { /* Observability is best-effort. */ }
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new OpenAiCompatibleCatalogError("response-too-large");
      }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

function projectCatalog(text: string, api: CatalogApi, observe: (facts: Partial<ModelHttpAttempt>) => void,
  observeImageCapability?: (modelId: string, capability: ImageCapability) => void): OmpCatalogModel[] {
  const invalid = (catalogIssue: ModelHttpAttempt["catalogIssue"]): never => {
    observe({ catalogIssue });
    throw new OpenAiCompatibleCatalogError("invalid-catalog");
  };
  let payload: unknown;
  try {
    payload = JSON.parse(text);
    observe({ bodyFormat: "json" });
  } catch {
    observe({ bodyFormat: !text.trim() ? "empty" : /^\s*</.test(text) ? "html" : "text" });
    return invalid("invalid_json");
  }
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    return invalid("invalid_root");
  }
  const record = payload as { data?: unknown; models?: unknown };
  const entries = Array.isArray(record.data)
    ? record.data
    : Array.isArray(record.models)
      ? record.models
      : null;
  if (!entries) return invalid("missing_collection");
  observe({ entryCount: Math.min(entries.length, 1_000_000) });
  if (!entries.length) return invalid("empty_collection");
  const models: OmpCatalogModel[] = [];
  const ids = new Set<string>();
  for (const item of entries) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
    const candidate = item as { id?: unknown; name?: unknown; slug?: unknown; display_name?: unknown; inputTokenLimit?: unknown; outputTokenLimit?: unknown };
    const positiveLimit = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
    // Relays may advertise Google limits in an OpenAI-shaped directory. These
    // are endpoint metadata regardless of the directory's authentication API.
    const tokenLimits = {
      ...(positiveLimit(candidate.inputTokenLimit) ? { contextWindow: candidate.inputTokenLimit } : {}),
      ...(positiveLimit(candidate.outputTokenLimit) ? { maxOutputTokens: candidate.outputTokenLimit } : {}),
    };
    const rawId = candidate.id ?? candidate.slug ?? (api === "google-generative-ai" ? candidate.name : undefined);
    const id = typeof rawId === "string" ? rawId.trim().replace(/^models\//, "") : rawId;
    const model = ompCatalogModelSchema.safeParse({
      id,
      name: typeof candidate.display_name === "string" ? candidate.display_name.trim() || id : typeof candidate.id === "string" && typeof candidate.name === "string" ? candidate.name.trim() || id : id,
      ...(Object.keys(tokenLimits).length ? { tokenLimits } : {}),
    });
    if (!model.success) continue;
    observeImageCapability?.(model.data.id, imageCapabilityFromCatalogEntry(item));
    if (ids.has(model.data.id)) continue;
    ids.add(model.data.id);
    models.push(model.data);
    if (models.length > maxCatalogModels) return invalid("too_many_models");
  }
  observe({ validCount: models.length });
  if (models.length === 0) return invalid("no_valid_models");
  return models.sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
}
