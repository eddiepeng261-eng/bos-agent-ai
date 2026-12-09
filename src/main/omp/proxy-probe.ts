import { EnvHttpProxyAgent, fetch as undiciFetch } from "undici";
import type { ProxyPreferences } from "../../shared/settings.js";
import { proxyEndpoint, type ProxyTestResult } from "../../shared/proxy.js";
import { PROXY_TEST_URL, proxyDispatcherOptions } from "./proxy-config.js";

const PROBE_TIMEOUT_MS = 10_000;

/** Finite reason catalogue for probe failures; unclassified errors stay "unknown". */
const REASON_BY_CODE: Record<string, ProxyTestResult["reason"]> = {
  UND_ERR_CONNECT_TIMEOUT: "timeout",
  UND_ERR_HEADERS_TIMEOUT: "timeout",
  UND_ERR_BODY_TIMEOUT: "timeout",
  UND_ERR_ABORTED: "timeout",
  ETIMEDOUT: "timeout",
  ENOTFOUND: "dns_failed",
  EAI_AGAIN: "dns_failed",
  ECONNREFUSED: "connect_failed",
  ECONNRESET: "connect_failed",
  EPROTO: "connect_failed",
  EACCES: "connect_failed",
  UND_ERR_SOCKET: "connect_failed",
};

function proxyProbeReason(error: unknown): ProxyTestResult["reason"] {
  let current: unknown = error;
  for (let depth = 0; depth < 3 && current instanceof Error; depth++) {
    if (current.name === "AbortError" || current.name === "TimeoutError") return "timeout";
    if ("code" in current && typeof current.code === "string") {
      const reason = REASON_BY_CODE[current.code];
      if (reason) return reason;
    }
    if (!("cause" in current)) break;
    current = current.cause;
  }
  return "unknown";
}

/**
 * One user-initiated connectivity probe against the form values, not the
 * saved config: the dispatcher is built per probe from those values and
 * closed after the full body is read. The shared pool stays untouched.
 */
export async function probeProxyConnection(
  preferences: ProxyPreferences,
): Promise<ProxyTestResult> {
  if (!proxyEndpoint(preferences.host, preferences.port)) return { ok: false, reason: "invalid_address" };
  const dispatcher = new EnvHttpProxyAgent(proxyDispatcherOptions(preferences));
  try {
    const response = await undiciFetch(PROXY_TEST_URL, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      dispatcher,
    });
    await response.arrayBuffer();
    if (response.status >= 200 && response.status < 300) {
      return { ok: true, httpStatus: response.status };
    }
    return { ok: false, httpStatus: response.status, reason: "http_status" };
  } catch (error) {
    return { ok: false, reason: proxyProbeReason(error) };
  } finally {
    await dispatcher.close().catch(() => undefined);
  }
}
