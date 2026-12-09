import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { LookupFunction } from "node:net";
import { Readable } from "node:stream";
import { request as undiciRequest } from "undici";
import { activeProxyConfig, proxyFetchDispatcher } from "./proxy-config.js";

export type OpenAiCompatibleCatalogFetch = (input: URL | RequestInfo, init?: RequestInit) => Promise<Response>;
export type ProviderNetworkObservation = {
  transport: "node_direct" | "app_proxy_dispatcher";
  stage: "connect" | "tls" | "headers" | "connect_or_headers";
  dnsMs?: number; tcpMs?: number; tlsMs?: number;
};

export function createOpenAiCompatibleFetch(lookup?: LookupFunction): OpenAiCompatibleCatalogFetch {
  return createProviderFetch(false, lookup);
}

/** Fixed POST probes share the catalog transport's redirect and credential boundaries. */
export function createModelVerificationFetch(observe?: (fact: ProviderNetworkObservation) => void): OpenAiCompatibleCatalogFetch {
  return createProviderFetch(true, undefined, observe);
}

function createProviderFetch(allowPost: boolean, lookup?: LookupFunction, observe?: (fact: ProviderNetworkObservation) => void): OpenAiCompatibleCatalogFetch {
  return async (input, init = {}) => {
    const url = requestUrl(input);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("Catalog address must be an HTTP(S) URL without embedded credentials");
    const method = (init.method ?? "GET").toUpperCase();
    if (method !== "GET" && !(allowPost && method === "POST")) throw new Error("OpenAI Compatible catalog requests must use GET");
    if (init.body != null && typeof init.body !== "string") throw new Error("Provider request body must be a JSON string");
    const headers = new Headers(init.headers);
    const report = (fact: ProviderNetworkObservation) => { try { observe?.(fact); } catch { /* Diagnostics must not affect transport. */ } };
    if (activeProxyConfig()) {
      // EnvHttpProxyAgent owns bypass decisions. Do not claim a proxy tunnel
      // or a completed TCP/TLS handshake that this boundary cannot observe.
      report({ transport: "app_proxy_dispatcher", stage: "connect_or_headers" });
      return await proxiedProviderRequest(url, method, headers, init);
    }
    report({ transport: "node_direct", stage: "connect" });
    const started = performance.now();
    return await new Promise<Response>((resolve, reject) => {
      let settled = false;
      const rejectOnce = (error: Error) => {
        if (settled) return;
        settled = true;
        reject(error);
      };
      const request = (url.protocol === "https:" ? httpsRequest : httpRequest)(url, {
        method,
        headers: Object.fromEntries(headers.entries()),
        lookup,
        agent: false,
        maxHeaderSize: 16 * 1024,
        signal: init.signal ?? undefined,
      }, response => {
        if (settled) {
          response.resume();
          return;
        }
        settled = true;
        const responseHeaders = new Headers();
        for (const [name, value] of Object.entries(response.headers)) {
          if (Array.isArray(value)) {
            for (const item of value) responseHeaders.append(name, item);
          } else if (value !== undefined) {
            responseHeaders.set(name, value);
          }
        }
        const status = normalizeOpenAiCompatibleResponseStatus(response.statusCode);
        const body = status === 204 || status === 205 || status === 304
          ? null
          : Readable.toWeb(response) as ReadableStream<Uint8Array>;
        resolve(new Response(body, { status, headers: responseHeaders }));
      });
      request.once("error", rejectOnce);
      if (observe) request.once("socket", socket => {
        const elapsed = () => Math.max(0, Math.round(performance.now() - started));
        socket.once("lookup", error => {
          if (!error) report({ transport: "node_direct", stage: "connect", dnsMs: elapsed() });
        });
        socket.once("connect", () => report({ transport: "node_direct", stage: url.protocol === "https:" ? "tls" : "headers", tcpMs: elapsed() }));
        if (url.protocol === "https:") socket.once("secureConnect", () => report({ transport: "node_direct", stage: "headers", tlsMs: elapsed() }));
      });
      request.end(init.body ?? undefined);
    });
  };
}

/**
 * Proxied path: undici request never follows redirects, so the raw status
 * passthrough matches the direct node:http path. DNS is resolved by the
 * proxy; the shared dispatcher owns the connection pool. A custom lookup
 * only applied to the direct path does not survive proxied egress.
 */
async function proxiedProviderRequest(
  url: URL,
  method: string,
  headers: Headers,
  init: RequestInit,
): Promise<Response> {
  const dispatcher = proxyFetchDispatcher();
  if (!dispatcher) throw new Error("Proxy dispatcher is unavailable");
  const response = await undiciRequest(url, {
    method,
    headers: Object.fromEntries(headers.entries()),
    // The whitelist above guarantees a JSON string body.
    body: typeof init.body === "string" ? init.body : undefined,
    signal: init.signal ?? undefined,
    dispatcher,
  });
  const responseHeaders = new Headers();
  for (const [name, value] of Object.entries(response.headers)) {
    if (Array.isArray(value)) {
      for (const item of value) responseHeaders.append(name, item);
    } else if (value !== undefined) {
      responseHeaders.set(name, value);
    }
  }
  const status = normalizeOpenAiCompatibleResponseStatus(response.statusCode);
  if (status === 204 || status === 205 || status === 304) {
    await response.body.dump();
    return new Response(null, { status, headers: responseHeaders });
  }
  return new Response(Readable.toWeb(response.body) as ReadableStream<Uint8Array>, {
    status,
    headers: responseHeaders,
  });
}

export function normalizeOpenAiCompatibleResponseStatus(status: number | undefined): number {
  return typeof status === "number" && Number.isInteger(status) && status >= 200 && status <= 599 ? status : 502;
}

function requestUrl(input: URL | RequestInfo): URL {
  if (input instanceof URL) return input;
  if (input instanceof Request) return new URL(input.url);
  return new URL(input);
}
