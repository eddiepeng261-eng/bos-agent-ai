import { modelDiagnosticEndpoint, modelDiagnosticId } from "../../shared/model-diagnostic-endpoint.js";
import { createHash } from "node:crypto";
import { modelHttpAttemptSchema, type ModelHttpAttempt } from "../../shared/model-http-diagnostics.js";

export function requestFacts(input: string | URL, init: RequestInit | undefined, ordinal: number, endpoint?: { baseUrl: string; credential: string; model?: string }): ModelHttpAttempt {
  const url = new URL(String(input)), headers = new Headers(init?.headers);
  const segments = url.pathname.split("/").filter(Boolean);
  const route: ModelHttpAttempt["route"] = /:streamGenerateContent$/.test(url.pathname) ? "stream_generate_content"
    : /:generateContent$/.test(url.pathname) ? "generate_content" : /\/chat\/completions$/.test(url.pathname) ? "chat_completions"
    : /\/models$/.test(url.pathname) ? "models" : /\/responses$/.test(url.pathname) ? "responses" : /\/messages$/.test(url.pathname) ? "messages" : "other";
  // Model namespaces are opaque. Only inspect the prefix before /models.
  const prefixSegments = segments.slice(0, segments.indexOf("models") >= 0 ? segments.indexOf("models") : -(route === "chat_completions" ? 2 : 1));
  const versions = prefixSegments.filter(s => ["v1", "v1beta", "v3"].includes(s));
  const rest = prefixSegments.filter(s => !["v1", "v1beta", "v3"].includes(s));
  const prefix = rest.length === 0 ? "root" : rest.join("/") === "api/plan" ? "api_plan" : "custom";
  const baseEndpoint = endpoint && modelDiagnosticEndpoint(endpoint.baseUrl, endpoint.credential);
  const requestEndpoint = endpoint && modelDiagnosticEndpoint(url.toString(), endpoint.credential);
  return {
    ...requestOutputLimit(init),
    ...(endpoint ? { baseEndpoint, requestEndpoint, ...(init?.method === "POST" ? { modelId: modelDiagnosticId(endpoint.model, endpoint.credential) } : {}), endpointOmitted: !baseEndpoint || !requestEndpoint } : {}),
    ordinal, method: init?.method === "POST" ? "POST" : !init?.method || init.method === "GET" ? "GET" : "other",
    // No userinfo, query or route secrets participate in the reference.
    originRef: createHash("sha256").update(url.origin).digest("hex"), route,
    version: versions.length > 1 ? "multiple" : versions[0] as "v1" | "v1beta" | "v3" ?? "none",
    prefix, extraSegments: Math.min(prefix === "custom" ? rest.length : 0, 1000), queryPresent: Boolean(url.search),
    authScheme: headers.has("x-goog-api-key") ? "x_goog_api_key" : headers.has("x-api-key") ? "x_api_key" : /^Bearer /i.test(headers.get("authorization") ?? "") ? "bearer" : url.searchParams.has("key") ? "query_key" : "none",
    streaming: url.searchParams.get("alt") === "sse" || (typeof init?.body === "string" && /"stream"\s*:\s*true/.test(init.body)), elapsedMs: 0,
  };
}

/** Inspect only the numeric generation limit, never retain the request body. */
function requestOutputLimit(init: RequestInit | undefined): Pick<ModelHttpAttempt, "outputLimit"> {
  if (init?.method !== "POST" || typeof init.body !== "string") return {};
  try {
    const body = JSON.parse(init.body);
    const value = body?.max_tokens ?? body?.max_output_tokens ?? body?.max_completion_tokens ?? body?.generationConfig?.maxOutputTokens;
    return Number.isSafeInteger(value) && value >= 0 ? { outputLimit: value } : {};
  } catch { return {}; }
}

/** Response IDs may contain service-controlled secrets. Only a hash leaves this boundary. */
export function responseRequestReference(response: Response): Partial<ModelHttpAttempt> {
  for (const name of ["request-id", "x-request-id", "x-amzn-requestid"] as const) {
    const value = response.headers.get(name);
    if (value && value.length <= 1024) return {
      upstreamRequestHeader: name,
      upstreamRequestRef: createHash("sha256").update(value).digest("hex"),
    };
  }
  return {};
}

export function responseMedia(response: Response): ModelHttpAttempt["media"] {
  const type = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  return !type ? "missing" : type === "text/event-stream" ? "sse" : type.includes("json") ? "json" : type === "text/html" ? "html" : type.startsWith("text/") ? "text" : "other";
}

/** These are signatures in an upstream response, not independently established causes. */
export function responseFacts(text: string, truncated = false): Partial<ModelHttpAttempt> {
  const facts: Partial<ModelHttpAttempt> = { bodyFormat: text.trim() ? /^\s*</.test(text) ? "html" : "text" : "empty", bodyTruncated: truncated };
  let message = "";
  try {
    const data = JSON.parse(text); facts.bodyFormat = "json";
    const error = data?.error ?? data?.response?.error;
    message = typeof error === "string" ? error : typeof error?.message === "string" ? error.message : typeof data?.message === "string" ? data.message : "";
    for (const value of [error?.code, error?.type, error?.status]) {
      const parsed = modelHttpAttemptSchema.shape.serviceCode.safeParse(value);
      if (parsed.success && parsed.data) { facts.serviceCode = parsed.data; break; }
    }
  } catch { /* Unstructured text is inspected only for finite routing signatures. */ }
  const routingText = message || text;
  facts.errorHint = /(?:not supported for|unsupported|unknown|not allowed)[^\n]{0,80}(?:generateContent|streamGenerateContent)|(?:generateContent|streamGenerateContent)[^\n]{0,80}(?:not supported|not allowed)|method not allowed/i.test(message) ? "method_not_supported"
    : /model[^\n]{0,240}(?:not found|does not exist|not supported|not available)/i.test(message) ? "model_not_found"
    : /cannot (?:get|post)\b|route[^\n]{0,80}not found|no route|unknown endpoint/i.test(routingText) ? "route_not_found"
    : /invalid api.?key|incorrect api.?key|unauthenticated/i.test(message) ? "credential_rejected"
    : /permission denied|access denied/i.test(message) ? "permission_denied"
    : /quota|insufficient balance/i.test(message) ? "quota_exceeded" : "unknown";
  return facts;
}
