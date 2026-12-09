import { EnvHttpProxyAgent, getGlobalDispatcher, setGlobalDispatcher, type Dispatcher } from "undici";
import { proxyEndpoint } from "../../shared/proxy.js";
import type { ProxyPreferences } from "../../shared/settings.js";

/**
 * Hosts the runtime and main-process egress must never route through the
 * proxy: OMP connects to the per-session gateway and tool bridges on
 * localhost, and a proxied localhost target would break every one of them.
 */
const LOCAL_BYPASS = ["localhost", "127.0.0.1", "::1", "[::1]"];

/** Fixed connectivity probe: the standard 204 endpoint; a working proxy reaches it. */
export const PROXY_TEST_URL = "https://www.gstatic.com/generate_204";

/**
 * Proxy is active only with a complete host:port. desktop.json may hold a
 * half-edited form ("enabled" without an address is storable by design), so
 * incompleteness means inactive rather than a validation failure.
 */
export function isProxyActive(preferences: ProxyPreferences): boolean {
  return preferences.enabled && proxyEndpoint(preferences.host, preferences.port) !== undefined;
}

/** User bypass entries plus localhost, in no_proxy syntax for undici and Bun alike. */
export function proxyBypass(preferences: ProxyPreferences): string[] {
  return [...LOCAL_BYPASS, ...preferences.bypass];
}

/** Explicit EnvHttpProxyAgent options: process.env may carry the user's shell proxy vars. */
export function proxyDispatcherOptions(preferences: ProxyPreferences): {
  httpProxy: string;
  httpsProxy: string;
  noProxy: string;
  maxResponseHeaderSize: number;
} {
  const url = proxyEndpoint(preferences.host, preferences.port);
  if (!url) throw new Error("Invalid proxy address");
  return {
    httpProxy: url,
    httpsProxy: url,
    noProxy: proxyBypass(preferences).join(","),
    // Matches the direct catalog transport's explicit response header bound.
    maxResponseHeaderSize: 16 * 1024,
  };
}

let activeConfig: ProxyPreferences | undefined;
let revision = 0;
let directDispatcher: Dispatcher | undefined;
let sharedDispatcher: EnvHttpProxyAgent | undefined;

/** Current active proxy config; undefined when disabled. Main-process egress reads this. */
export function activeProxyConfig(): ProxyPreferences | undefined {
  return activeConfig;
}

/** Bumped on every apply; dispatcher caches compare it and rebuild when settings change. */
export function activeProxyRevision(): number {
  return revision;
}

/** Main egress without gateway timeouts shares the process proxy pool. */
export function proxyFetchDispatcher(): EnvHttpProxyAgent | undefined {
  return sharedDispatcher;
}

/** Replace the pool after a committed preference change and drain old requests. */
export function applyProxyPreferences(preferences: ProxyPreferences): void {
  const next = isProxyActive(preferences) ? preferences : undefined;
  const dispatcher = next ? new EnvHttpProxyAgent(proxyDispatcherOptions(next)) : undefined;
  const previous = sharedDispatcher;
  activeConfig = next;
  sharedDispatcher = dispatcher;
  revision++;
  if (dispatcher) {
    directDispatcher ??= getGlobalDispatcher();
    setGlobalDispatcher(dispatcher);
  } else if (directDispatcher) {
    setGlobalDispatcher(directDispatcher);
    directDispatcher = undefined;
  }
  void previous?.close().catch(() => undefined);
}

/**
 * Runtime env triple for OMP direct provider calls; Bun fetch reads these per
 * request. Empty when inactive: the allowlisted spawn env must not carry
 * shell proxy variables either.
 */
export function proxyRuntimeEnv(): Record<string, string> {
  const config = activeConfig;
  const url = config && proxyEndpoint(config.host, config.port);
  if (!config || !url) return {};
  return {
    HTTP_PROXY: url,
    HTTPS_PROXY: url,
    NO_PROXY: proxyBypass(config).join(","),
  };
}
