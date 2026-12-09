import { realpathSync } from "node:fs";

const HEX_TOKEN = /^[a-f0-9]{64}$/u;

export interface HostExtensionBridge {
  readonly url: string;
  readonly endpoint: URL;
  readonly token: string;
  readonly directory: string;
  isOwningMainSession(ctx: {
    agent?: { kind?: unknown };
    sessionManager: { getSessionDir(): string };
  }): boolean;
  postJson(
    path: string,
    body: unknown,
    options?: { signal?: AbortSignal; timeoutMs?: number },
  ): Promise<Response>;
}

/** Validate a Main-issued loopback bridge binding (URL + 64-hex token + session directory). */
export function createHostExtensionBridge(options: {
  url: string | undefined;
  token: string | undefined;
  directory: string | undefined;
  invalidMessage: string;
  unavailableMessage?: string;
}): HostExtensionBridge | null {
  const { url, token, directory } = options;
  if (!url || !token || !directory) {
    if (options.unavailableMessage) throw new Error(options.unavailableMessage);
    return null;
  }
  let endpoint: URL;
  try {
    endpoint = new URL(url);
  } catch {
    throw new Error(options.invalidMessage);
  }
  if (
    endpoint.protocol !== "http:" ||
    endpoint.hostname !== "127.0.0.1" ||
    !endpoint.port ||
    endpoint.pathname !== "/" ||
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash ||
    !HEX_TOKEN.test(token)
  ) {
    throw new Error(options.invalidMessage);
  }

  return {
    url,
    endpoint,
    token,
    directory,
    isOwningMainSession(ctx) {
      return (
        ctx.agent?.kind === "main" &&
        realpathSync(ctx.sessionManager.getSessionDir()) ===
          realpathSync(directory)
      );
    },
    postJson(path, body, requestOptions = {}) {
      const signals: AbortSignal[] = [];
      if (requestOptions.timeoutMs !== undefined) {
        signals.push(AbortSignal.timeout(requestOptions.timeoutMs));
      }
      if (requestOptions.signal) signals.push(requestOptions.signal);
      const signal =
        signals.length > 1
          ? AbortSignal.any(signals)
          : signals[0];
      return fetch(new URL(path, endpoint), {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
        redirect: "error",
        ...(signal ? { signal } : {}),
      });
    },
  };
}
