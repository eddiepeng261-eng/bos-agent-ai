import type { IncomingMessage, ServerResponse } from "node:http";
import type { GatewayReason } from "../../shared/diagnostics.js";
import type { ModelGatewayDiagnosticObservation } from "./model-gateway.js";
import type { ModelTransportObservation } from "./model-transport-observation.js";
import { dispatchCommunityImage, type OpenAiImageGenerationBody } from "./image-transport/index.js";
import { parseGeminiGenerationPath } from "./gemini-generation-routing.js";

export type Target = {
  baseUrl: string;
  api: string;
  request?: (body: string, signal: AbortSignal) => Promise<import("undici").Response>;
};

export function validateTarget(target: Target): void {
  const base = new URL(target.baseUrl);
  if (
    !["https:", "http:"].includes(base.protocol) ||
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    ![
      "openai",
      "openai-completions",
      "openai-responses",
      "anthropic-messages",
      "google-generative-ai",
    ].includes(target.api)
  )
    throw new Error("模型服务地址或协议无效。");
}

export function modelGatewayHeaders(request: IncomingMessage, api: string, credential: string): Headers {
  const headers = new Headers({
    "content-type": "application/json",
    accept: "text/event-stream, application/json",
  });
  for (const key of [
    "anthropic-version",
    "anthropic-beta",
    "openai-beta",
  ]) {
    const value = request.headers[key];
    if (typeof value === "string") headers.set(key, value);
  }
  if (api === "google-generative-ai") {
    headers.set("x-goog-api-key", credential);
  } else if (api === "anthropic-messages")
    headers.set("x-api-key", credential);
  else headers.set("authorization", "Bearer " + credential);
  return headers;
}

export function modelGatewayRoute(api: string, pathname: string, rawPath: string) {
  const google = api === "google-generative-ai";
  const geminiRequest = google ? parseGeminiGenerationPath(rawPath.split("?")[0]!) : undefined;
  // OMP posts reference images to `/images/edits`; both image routes end in the
  // same adapter, which picks its own edit protocol from the connection.
  const imageGeneration = pathname === "/images/generations" || pathname === "/images/edits";
  const allowed = imageGeneration || (google ? geminiRequest !== undefined
    : api === "anthropic-messages" ? /^\/(?:v1\/)?messages$/u.test(pathname)
    : api === "openai" ? ["/responses", "/chat/completions"].includes(pathname)
    : api === "openai-responses" ? pathname === "/responses"
    : pathname === "/chat/completions");
  const encodedPath = /%2f|%5c|%2e|\\/iu.test(rawPath) && !geminiRequest;
  return { google, geminiRequest, imageGeneration, allowed, encodedPath };
}

export async function forwardGatewayImage({ target, body, credential, signal, transport, response, observe, fail }: {
  target: Target;
  body: OpenAiImageGenerationBody;
  credential: string;
  signal: AbortSignal;
  transport?: ModelTransportObservation;
  response: ServerResponse;
  observe(fields: Pick<ModelGatewayDiagnosticObservation, "phase" | "outcome" | "httpStatus" | "byteCount">): void;
  fail(status: number, reason: GatewayReason, message: string): void;
}): Promise<void> {
  const adapted = await dispatchCommunityImage(
    target.baseUrl,
    body,
    credential,
    signal,
    (...args) => {
      observe({
        phase: "upstream_dispatched", outcome: "succeeded",
      });
      return fetch(...args);
    },
    transport,
    target.api,
  );
  if (!adapted.ok) {
    fail(adapted.status, adapted.reason, adapted.message);
    return;
  }
  observe({
    phase: "headers_received",
    httpStatus: adapted.status,
    outcome: "succeeded",
  });
  const redacted = adapted.body.split(credential).join("[REDACTED]");
  response.writeHead(adapted.status, {
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  response.end(redacted);
  observe({
    phase: "first_byte",
    outcome: "succeeded",
  });
  observe({
    phase: "completed",
    byteCount: Buffer.byteLength(redacted, "utf8"),
    outcome: "succeeded",
  });
}
