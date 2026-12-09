import { Readable, Transform, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import type { ServerResponse } from "node:http";
import { Agent, EnvHttpProxyAgent, fetch as undiciFetch } from "undici";
import type { Dispatcher, Response as UndiciResponse } from "undici";
import type { DiagnosticsFields } from "../../shared/diagnostics.js";
import { transportErrorCodes } from "../../shared/model-transport-diagnostics.js";
import type { ModelTransportObservation } from "./model-transport-observation.js";
import { ResponsesSseEscapeRepair } from "./responses-sse-escape.js";
import { geminiGenerationUrl, parseGeminiGenerationPath } from "./gemini-generation-routing.js";
import {
  activeProxyConfig,
  activeProxyRevision,
  proxyDispatcherOptions,
} from "./proxy-config.js";

/**
 * Idle window between upstream body chunks before the gateway aborts one
 * generation. undici's default body timeout is 300s, which raced the client's
 * own stream watchdog and destroyed the downstream socket first (issue: the
 * turn then surfaced an opaque "socket connection was closed" error instead of
 * the reason). Widen the window above the client watchdog; the request
 * deadline still bounds every request.
 */
export const DEFAULT_UPSTREAM_IDLE_TIMEOUT_MS = 10 * 60_000;
const upstreamDispatchers = new Map<number, Dispatcher>();
let dispatchersProxyRevision = -1;

function upstreamDispatcher(idleTimeoutMs: number): Dispatcher {
  // Settings changes rebuild the cache: a dispatcher built for the previous
  // proxy must not keep routing later generations of a long-lived session.
  const revision = activeProxyRevision();
  if (revision !== dispatchersProxyRevision) {
    for (const stale of upstreamDispatchers.values()) stale.close().catch(() => undefined);
    upstreamDispatchers.clear();
    dispatchersProxyRevision = revision;
  }
  let dispatcher = upstreamDispatchers.get(idleTimeoutMs);
  if (!dispatcher) {
    const proxy = activeProxyConfig();
    dispatcher = proxy
      ? new EnvHttpProxyAgent({
          ...proxyDispatcherOptions(proxy),
          // 0 disables the timeout; the request deadline stays the hard bound.
          bodyTimeout: idleTimeoutMs,
          headersTimeout: idleTimeoutMs,
        })
      : new Agent({
          // 0 disables the timeout; the request deadline stays the hard bound.
          bodyTimeout: idleTimeoutMs,
          headersTimeout: idleTimeoutMs,
        });
    upstreamDispatchers.set(idleTimeoutMs, dispatcher);
  }
  return dispatcher;
}

export function isUpstreamTimeoutError(error: unknown): boolean {
  return upstreamErrorCodes(error).some(
    (code) => code === "UND_ERR_BODY_TIMEOUT" || code === "UND_ERR_HEADERS_TIMEOUT",
  );
}

/** First safe transport code from the error chain, for the delivered reason. */
export function upstreamErrorCode(error: unknown): string | undefined {
  return upstreamErrorCodes(error)[0];
}

/** Only the finite code catalogue is safe to name; never an arbitrary message. */
function upstreamErrorCodes(error: unknown): string[] {
  const codes: string[] = [];
  let current = error;
  for (let depth = 0; depth < 3 && current instanceof Error; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string") {
      const safe = transportErrorCodes.find((entry) => entry === code);
      if (safe && !codes.includes(safe)) codes.push(safe);
    }
    current = (current as { cause?: unknown }).cause;
  }
  return codes;
}

/** The frame that ends a generation. A client that closes after one of these has
 * the whole generation, so the close is a completion rather than a cancellation. */
const TERMINAL_FRAME: Record<string, string> = {
  openai: "[DONE]",
  "openai-completions": "[DONE]",
  "openai-responses": "response.completed",
  "anthropic-messages": "message_stop",
};

/** Forward one generation request; URL routing and wire semantics stay here. */
export async function forwardModelStream(options: {
  baseUrl: string; api: string; url: URL; headers: Headers; body: string;
  signal: AbortSignal; response: ServerResponse; credential: string;
  transport?: ModelTransportObservation;
  request?: (body: string, signal: AbortSignal) => Promise<UndiciResponse>;
  idleTimeoutMs?: number;
  onUpstreamFailure: () => void;
  /** Called once when the terminal frame reaches the downstream response. */
  onTerminal?: () => void;
  observe: (fields: Pick<DiagnosticsFields["gateway.request"], "phase" | "outcome" | "httpStatus" | "byteCount">) => void;
}): Promise<void> {
  const { baseUrl, api, url, headers, body, signal, response, credential, transport, observe } = options;
  let target: URL;
  if (api === "google-generative-ai") {
    const request = parseGeminiGenerationPath(url.pathname);
    if (!request) throw new Error("Invalid Gemini generation path");
    target = geminiGenerationUrl(baseUrl, request.modelId, request.action);
  } else {
    target = new URL(
      (api === "anthropic-messages" ? baseUrl.replace(/\/+$/u, "").replace(/\/v1$/u, "") : baseUrl.replace(/\/+$/u, "")) +
      url.pathname.replace(/^\/v1beta\//u, "/"),
    );
  }
  if (api === "google-generative-ai" && url.searchParams.get("alt") === "sse") target.searchParams.set("alt", "sse");
  transport?.dispatch();
  observe({ phase: "upstream_dispatched", outcome: "succeeded" });
  let upstream: UndiciResponse;
  try {
    // Plain header record: package undici must not brand-check a foreign Headers.
    upstream = options.request ? await options.request(body, signal) : await undiciFetch(target, {
      method: "POST", headers: Object.fromEntries(headers), body,
      redirect: "error", signal,
      dispatcher: upstreamDispatcher(options.idleTimeoutMs ?? DEFAULT_UPSTREAM_IDLE_TIMEOUT_MS),
    });
  } catch (error) {
    options.onUpstreamFailure();
    transport?.sourceFailed(error);
    throw error;
  }
  transport?.headers(upstream, url.pathname === "/chat/completions");
  observe({ phase: "headers_received", httpStatus: upstream.status, outcome: "succeeded" });
  const totalOutBytes = await pipeModelStream(upstream, response, credential, {
    onFirstByte: () => observe({ phase: "first_byte", outcome: "succeeded" }),
    onUpstreamFailure: (error) => { options.onUpstreamFailure(); transport?.sourceFailed(error); },
    transport,
    terminalFrame: TERMINAL_FRAME[api],
    onTerminal: options.onTerminal,
    repairResponsesEscapes: url.pathname === "/responses" && upstream.status === 200 &&
      upstream.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() === "text/event-stream",
  });
  transport?.end("completed");
  observe({ phase: "completed", byteCount: totalOutBytes, outcome: "succeeded" });
}

/**
 * Counts time the downstream response refused writes (client stopped reading).
 * Without it a stalled reader and a silent upstream both look like "no chunks".
 * Returns a stop guard that also flushes a still-open blocked window.
 */
export function observeDownstreamBackpressure(
  response: ServerResponse,
  transport?: ModelTransportObservation,
): { stop: () => void } {
  let blockedSince: number | undefined;
  const original = response.write;
  const drained = (): void => {
    if (blockedSince === undefined) return;
    transport?.writeBlocked(performance.now() - blockedSince);
    blockedSince = undefined;
  };
  response.on("drain", drained);
  response.write = ((...args: Parameters<typeof original>) => {
    const accepted = original.apply(response, args);
    if (!accepted && blockedSince === undefined) blockedSince = performance.now();
    return accepted;
  }) as typeof original;
  return {
    stop: (): void => {
      response.off("drain", drained);
      // A response destroyed before draining still reports how long it was blocked.
      drained();
    },
  };
}

/** Redact before forwarding, including credentials split across transport chunks.
 * Report source failure before pipeline destroys the downstream response. */
export async function pipeModelStream(
  upstream: UndiciResponse,
  response: ServerResponse,
  credential: string,
  hooks: {
    onFirstByte: () => void;
    onUpstreamFailure: (error: unknown) => void;
    transport?: ModelTransportObservation;
    terminalFrame?: string;
    onTerminal?: () => void;
    repairResponsesEscapes?: boolean;
  },
): Promise<number> {
  const { onFirstByte, onUpstreamFailure, transport, terminalFrame, onTerminal } = hooks;
  response.writeHead(upstream.status, {
    "content-type": upstream.headers.get("content-type") ?? "application/json",
    "cache-control": "no-store",
  });
  if (!upstream.body) {
    response.end();
    return 0;
  }
  // Providers sometimes echo invalid keys in error bodies; redact even when
  // the key is split across transport chunks, before it reaches OMP/history.
  const secret = credential;
  const repair = hooks.repairResponsesEscapes ? new ResponsesSseEscapeRepair() : undefined;
  const decoder = new TextDecoder();
  let pending = "";
  let totalOutBytes = 0;
  let firstByteEmitted = false;
  let terminalSeen = false;
  let scanTail = "";
  const emitFirstByte = onFirstByte;
  // The marker may straddle two upstream chunks; keep one marker-length tail.
  const scan = (text: string): void => {
    if (!terminalFrame || terminalSeen) return;
    const window = scanTail + text;
    if (window.includes(terminalFrame)) {
      terminalSeen = true;
      onTerminal?.();
      return;
    }
    scanTail = window.slice(1 - terminalFrame.length);
  };
  const redact = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      transport?.received(chunk.length);
      if (!firstByteEmitted && chunk.length > 0) {
        firstByteEmitted = true;
        emitFirstByte();
      }
      const decoded = decoder.decode(chunk, { stream: true });
      transport?.inspectChunk(decoded);
      scan(decoded);
      pending += decoded;
      let position: number;
      while (secret && (position = pending.indexOf(secret)) !== -1) {
        const part = pending.slice(0, position) + "[REDACTED]";
        forward(part);
        pending = pending.slice(position + secret.length);
      }
      let retained = Math.min(pending.length, Math.max(0, secret.length - 1));
      while (retained > 0 && !pending.endsWith(secret.slice(0, retained)))
        retained--;
      const safe = pending.length - retained;
      forward(pending.slice(0, safe));
      pending = pending.slice(safe);
      callback();
    },
    flush(callback) {
      const tail = decoder.decode();
      transport?.inspectChunk(tail);
      const flushed = pending + tail;
      scan(flushed);
      const finalPart = secret ? flushed.split(secret).join("[REDACTED]") : flushed;
      forward(finalPart, true);
      callback();
    },
  });
  function emit(part: string): void {
    totalOutBytes += Buffer.byteLength(part, "utf8");
    redact.push(part);
  }
  function forward(part: string, endOfStream = false): void {
    if (repair) repair.push(part, emit, endOfStream);
    else emit(part);
  }
  const source = Readable.fromWeb(upstream.body as WebReadableStream);
  source.once("error", onUpstreamFailure);
  const backpressure = observeDownstreamBackpressure(response, transport);
  // pipeline destroys its destination on any source error. Writing through a
  // relay keeps the real response writable so callers can still deliver the
  // in-protocol failure frame instead of an opaque socket close.
  const relay = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      if (response.destroyed || response.writableEnded) {
        callback();
        return;
      }
      // A refused write means the client stalled; wait for drain so the
      // backpressure window stays measurable and pipeline stops pulling.
      if (response.write(chunk)) {
        callback();
        return;
      }
      const done = (error?: Error | null): void => {
        response.off("drain", onDrain);
        response.off("close", onClose);
        callback(error ?? undefined);
      };
      const onDrain = (): void => done();
      const onClose = (): void => done();
      response.once("drain", onDrain);
      response.once("close", onClose);
    },
  });
  try {
    await pipeline(source, redact, relay);
    if (!response.destroyed && !response.writableEnded) response.end();
  } finally {
    backpressure.stop();
  }
  return totalOutBytes;
}

/**
 * Deliver one in-protocol failure frame so the client surfaces the reason
 * instead of an opaque socket close. Only called on upstream failures: the
 * client is still connected and ordinary chunks carry no failure envelope.
 */
export function interruptModelResponse(
  response: ServerResponse,
  api: string,
  status: number,
  message = "Model request refused or unavailable",
): void {
  if (response.destroyed) return;
  if (!response.headersSent) {
    refuseModelResponse(response, status, message);
    return;
  }
  // google-generative-ai has no verified mid-stream failure frame; keep the
  // previous destroy behavior there instead of risking a swallowed failure.
  let frame: string;
  if (api === "anthropic-messages") {
    frame = `event: error\ndata: ${JSON.stringify({
      type: "error",
      error: { type: "api_error", message },
    })}\n\n`;
  } else if (api === "google-generative-ai") {
    response.destroy();
    return;
  } else {
    frame = `data: ${JSON.stringify({
      error: { message, type: "upstream_error", code: String(status) },
    })}\n\n`;
  }
  try {
    response.write(frame);
    response.end();
  } catch {
    response.destroy();
  }
}

/** An interrupted response cannot receive a second HTTP status/body. */
export function refuseModelResponse(
  response: ServerResponse,
  status: number,
  message = "Model request refused or unavailable",
): void {
  if (!response.headersSent && !response.destroyed) {
    response.writeHead(status, {
      "content-type": "application/json",
      "cache-control": "no-store",
    });
    response.end(JSON.stringify({ error: message }));
  } else response.destroy();
}
