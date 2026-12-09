// Executed only by the bundled Bun. The Main process owns all durable secrets.
import { Database } from "bun:sqlite";
import { randomUUID, randomBytes } from "node:crypto";
import { createInterface } from "node:readline";
import { logger } from "@oh-my-pi/pi-utils";

logger.setTransports({ file: false, console: false });
const { AuthStorage, SqliteAuthCredentialStore } = await import(
  "@oh-my-pi/pi-coding-agent/session/auth-storage"
);
const { startAuthBroker } = await import("@oh-my-pi/pi-ai/auth-broker");
const { ModelRegistry } = await import(
  "@oh-my-pi/pi-coding-agent/config/model-registry"
);
const { getSupportedEfforts } = await import("@oh-my-pi/pi-catalog/model-thinking");
type Credential = {
  type: "oauth";
  access: string;
  refresh: string;
  expires: number;
  [key: string]: unknown;
};
let provider: string | undefined,
  revision = 0,
  committed = "null";
let store: InstanceType<typeof SqliteAuthCredentialStore> | undefined;
let storage: InstanceType<typeof AuthStorage> | undefined;
let broker: ReturnType<typeof startAuthBroker> | undefined;
let brokerToken = "";
let attemptId: string | undefined, controller: AbortController | undefined;
let queue = Promise.resolve();
const acknowledgements = new Map<
  string,
  {
    resolve: (revision: number) => void;
    reject: () => void;
    timer: ReturnType<typeof setTimeout>;
  }
>();
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const canonical = (value: Credential | null) =>
  value === null
    ? "null"
    : JSON.stringify(
        Object.fromEntries(
          Object.entries(value).sort(([a], [b]) => a.localeCompare(b)),
        ),
      );
const send = (frame: Record<string, unknown>) =>
  process.stdout.write(JSON.stringify(frame) + "\n");

// OMP's declarative browser flow embeds at most 500 response characters in
// this exact error prefix. Only fixed codes may leave the private helper;
// descriptions, arbitrary messages and unknown/truncated JSON stay private.
function tokenRejection(error: unknown): string | undefined {
  if (provider !== "openai-codex" || !(error instanceof Error)) return;
  const value = error as Error & { kind?: unknown; status?: unknown };
  if (value.kind !== "token-exchange" || typeof value.status !== "number") return;
  const prefix = `openai-codex token exchange failed: ${value.status} `;
  if (!value.message.startsWith(prefix) || value.message.length > 1024) return;
  const body = value.message.slice(prefix.length).trim();
  if (/^(?:<!doctype html\b|<html\b)/i.test(body)) return "html_response";
  try {
    const parsed = JSON.parse(body);
    const code = typeof parsed?.error === "string" ? parsed.error : parsed?.error?.code;
    if (["invalid_grant", "invalid_client", "invalid_request", "access_denied",
      "unauthorized_client", "unsupported_grant_type", "invalid_scope",
      "unsupported_country_region_territory"].includes(code)) return code;
  } catch { /* An unknown or truncated response is not a known refusal. */ }
}

function loginFailure(error: unknown, phase: "native_login" | "vault_commit") {
  const value = error as { kind?: unknown; name?: unknown; code?: unknown; status?: unknown } | null;
  const reason = value?.kind === "timeout" || value?.name === "TimeoutError" || value?.code === "ETIMEDOUT"
    ? "timeout"
    : ["ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "EAI_AGAIN", "ConnectionRefused", "ConnectionClosed"].includes(String(value?.code))
      ? "network"
      : value?.kind === "token-exchange" || value?.kind === "http"
        ? "token_exchange"
        : value?.kind === "validation" ? "invalid_response" : "unknown";
  const status = value?.status;
  const rejection = phase === "native_login" ? tokenRejection(error) : undefined;
  return { phase, reason, ...(typeof status === "number" && Number.isInteger(status) && status >= 400 && status <= 599 ? { httpStatus: status } : {}), ...(rejection ? { rejection } : {}) };
}

function credential(raw: unknown): Credential | null {
  if (raw === null) return null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error();
  const value = raw as Credential;
  const keys = new Set([
    "type",
    "access",
    "refresh",
    "expires",
    "enterpriseUrl",
    "projectId",
    "email",
    "accountId",
    "apiEndpoint",
    "orgId",
    "orgName",
    "authorizedAt",
  ]);
  if (
    Object.keys(value).some((key) => !keys.has(key)) ||
    value.type !== "oauth" ||
    typeof value.access !== "string" ||
    !value.access ||
    typeof value.refresh !== "string" ||
    !value.refresh ||
    typeof value.expires !== "number" ||
    !Number.isFinite(value.expires) ||
    value.expires < 0
  )
    throw new Error();
  for (const [key, item] of Object.entries(value)) {
    if (key === "expires" || key === "authorizedAt") {
      if (typeof item !== "number" || !Number.isFinite(item) || item < 0)
        throw new Error();
    } else if (
      typeof item !== "string" ||
      item.length > 16384 ||
      /[\u0000\r\n]/.test(item)
    )
      throw new Error();
  }
  return value;
}
async function flush(): Promise<void> {
  if (!store || !provider) throw new Error();
  const rows = store.listAuthCredentials(provider);
  if (
    rows.length > 1 ||
    store.listAuthCredentials().some((row) => row.provider !== provider)
  )
    throw new Error();
  const current = credential(rows[0]?.credential ?? null),
    serialized = canonical(current);
  if (serialized === committed) return;
  const requestId = randomUUID();
  const next = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => {
      acknowledgements.delete(requestId);
      reject(new Error());
    }, 20_000);
    acknowledgements.set(requestId, {
      resolve,
      reject: () => reject(new Error()),
      timer,
    });
    send({
      type: "persist",
      requestId,
      providerId: provider,
      revision,
      credential: current,
      ...(attemptId ? { attemptId } : {}),
    });
  });
  if (next !== revision + 1) throw new Error();
  revision = next;
  committed = serialized;
}
async function close(): Promise<void> {
  controller?.abort();
  for (const ack of acknowledgements.values()) {
    clearTimeout(ack.timer);
    ack.reject();
  }
  acknowledgements.clear();
  await broker?.close();
  storage?.close();
}
const readable = createInterface({ input: process.stdin, crlfDelay: Infinity });
readable.on("line", (line) => {
  let frame: Record<string, unknown>;
  try {
    if (Buffer.byteLength(line) > 128 * 1024) throw new Error();
    frame = JSON.parse(line);
    if (
      !frame ||
      !uuid.test(String(frame.requestId)) ||
      !["openai-codex", "anthropic", "xai-oauth"].includes(
        String(frame.providerId),
      )
    )
      throw new Error();
    if (provider && frame.providerId !== provider) throw new Error();
    const type = String(frame.type);
    const fields: Record<string, string[]> = {
      init: ["revision", "credential"],
      login: ["method", "attemptId"],
      cancel: ["attemptId"],
      broker: ["method", "path"],
      models: ["refresh"],
      flush: [],
      close: [],
      commitAck: ["ok", "revision"],
    };
    if (
      !Object.hasOwn(fields, type) ||
      Object.keys(frame).some(
        (key) =>
          !["type", "requestId", "providerId", ...fields[type]].includes(key),
      )
    )
      throw new Error();
    if (type === "commitAck") {
      const ack = acknowledgements.get(String(frame.requestId));
      if (!ack) throw new Error();
      acknowledgements.delete(String(frame.requestId));
      clearTimeout(ack.timer);
      if (frame.ok === true && Number.isSafeInteger(frame.revision))
        ack.resolve(frame.revision as number);
      else ack.reject();
      return;
    }
    if (type === "cancel") {
      if (frame.attemptId === attemptId) controller?.abort();
      send({
        type: "result",
        requestId: frame.requestId,
        providerId: frame.providerId,
        ok: true,
      });
      return;
    }
  } catch {
    void close().finally(() => process.exit(1));
    return;
  }
  queue = queue
    .then(async () => {
      let body: unknown;
      let loginPhase: "native_login" | "vault_commit" = "native_login";
      try {
        switch (frame.type) {
          case "init": {
            if (
              storage ||
              !Number.isSafeInteger(frame.revision) ||
              (frame.revision as number) < 0
            )
              throw new Error();
            provider = String(frame.providerId);
            revision = frame.revision as number;
            const initial = credential(frame.credential);
            store = new SqliteAuthCredentialStore(new Database(":memory:"));
            if (initial)
              await store.replaceAuthCredentials(provider, [initial]);
            storage = new AuthStorage(store);
            await storage.credentials.reload();
            committed = canonical(
              credential(
                store.listAuthCredentials(provider)[0]?.credential ?? null,
              ),
            );
            brokerToken = randomBytes(32).toString("base64url");
            broker = startAuthBroker({
              storage,
              bind: "127.0.0.1:0",
              bearerTokens: [brokerToken],
              disableRefresher: true,
            });
            break;
          }
          case "login": {
            if (
              !storage ||
              !store ||
              attemptId ||
              !uuid.test(String(frame.attemptId)) ||
              !["browser", "device_code"].includes(String(frame.method)) ||
              (frame.method === "device_code" &&
                provider !== "openai-codex" &&
                provider !== "xai-oauth")
            )
              throw new Error();
            attemptId = String(frame.attemptId);
            controller = new AbortController();
            // New account authorization replaces the in-memory pool only after success.
            await store.replaceAuthCredentials(provider!, []);
            await storage.credentials.reload();
            await storage.oauth.login(
              frame.method === "device_code" && provider === "openai-codex"
                ? "openai-codex-device"
                : provider!,
              {
                signal: controller.signal,
                onAuth: (info) =>
                  send({
                    type: "auth",
                    providerId: provider,
                    attemptId,
                    url: info.url,
                    ...(info.instructions
                      ? { instructions: info.instructions }
                      : {}),
                  }),
                onProgress: () =>
                  send({ type: "progress", providerId: provider, attemptId }),
                // Override native eager paste-code fallback: original UI completes browser login
                // through the loopback callback and has no manual credential input control.
                onManualCodeInput: (signal) =>
                  new Promise<string>((_resolve, reject) => {
                    if (signal?.aborted) {
                      reject(new Error("OAuth cancelled"));
                      return;
                    }
                    signal?.addEventListener(
                      "abort",
                      () => reject(new Error("OAuth cancelled")),
                      { once: true },
                    );
                  }),
                onPrompt: async () => {
                  throw new Error("Original OAuth input is unavailable");
                },
              },
            );
            if (
              controller.signal.aborted ||
              !store.listAuthCredentials(provider!)[0]
            )
              throw new Error();
            loginPhase = "vault_commit";
            await flush();
            attemptId = undefined;
            controller = undefined;
            break;
          }
          case "models": {
            if (!storage || typeof frame.refresh !== "boolean" || attemptId)
              throw new Error();
            const registry = new ModelRegistry(storage, undefined, {
              ignoreLocalModelConfig: true,
            });
            if (frame.refresh)
              await registry.refreshProvider(provider!, "online");
            body = registry
              .getAvailableForProviders(new Set([provider!]))
              .map((model) => {
                const efforts = getSupportedEfforts(model);
                return { id: model.id, name: model.name, capabilities: {
                  reasoning: model.reasoning,
                  thinkingLevels: model.thinking?.requiresEffort && efforts.length ? [...efforts] : ["off", ...efforts],
                } };
              });
            if (Array.isArray(body) && !body.length && provider === "xai-oauth") {
              body = [
                { id: "grok-4.6", name: "Grok 4.6" },
                { id: "grok-2-latest", name: "Grok 2" },
              ];
            }
            await flush();
            break;
          }
          case "broker": {
            if (!storage || !store || !broker || attemptId) throw new Error();
            const path = String(frame.path),
              method = String(frame.method),
              refresh = path.match(
                /^\/v1\/credential\/(\d+)\/refresh(?:\?reason=auth-recovery)?$/,
              );
            const allowed =
              (method === "GET" &&
                [
                  "/v1/healthz",
                  "/v1/snapshot",
                  "/v1/usage",
                  "/v1/credentials/disabled",
                ].includes(path)) ||
              (method === "POST" &&
                refresh &&
                store
                  .listAuthCredentials(provider!)
                  .some((row) => row.id === Number(refresh[1])));
            if (!allowed) {
              body = { status: 403, body: { error: "OAuth request refused" } };
              break;
            }
            await flush();
            const response = await fetch(broker.url + path, {
              method,
              headers: { authorization: `Bearer ${brokerToken}` },
              redirect: "error",
              signal: AbortSignal.timeout(25_000),
            });
            const data = await response.json();
            await flush();
            body = response.ok
              ? { status: response.status, body: data }
              : {
                  status: response.status,
                  body: { error: "OAuth request failed" },
                };
            break;
          }
          case "flush":
            await flush();
            break;
          case "close":
            await close();
            break;
          default:
            throw new Error();
        }
        send({
          type: "result",
          requestId: frame.requestId,
          providerId: frame.providerId,
          ok: true,
          ...(body !== undefined ? { body } : {}),
        });
        if (frame.type === "close") process.exit(0);
      } catch (error) {
        if (frame.type === "models") {
          try {
            await flush();
            send({
              type: "result",
              requestId: frame.requestId,
              providerId: frame.providerId,
              ok: false,
            });
            return;
          } catch {
            /* A failed persistence barrier is fatal. */
          }
        }
        send({
          type: "result",
          requestId: frame.requestId,
          providerId: frame.providerId,
          ok: false,
          ...(frame.type === "login" ? { failure: loginFailure(error, loginPhase) } : {}),
        });
        await close().catch(() => undefined);
        process.exit(1);
      }
    })
    .catch(() => process.exit(1));
});
readable.on("close", () => {
  void close().finally(() => process.exit(0));
});
process.on("SIGTERM", () => {
  void close().finally(() => process.exit(0));
});
