// Managed Bun only. OAuth algorithms belong to the locked OMP package; Main owns durable secrets.
import { createInterface } from "node:readline";
import { randomBytes } from "node:crypto";
import { Database } from "bun:sqlite";
import { logger } from "@oh-my-pi/pi-utils";
logger.setTransports({ file: false, console: false });
const { MCPOAuthFlow, mcpOAuthCredentialId } = await import("@oh-my-pi/pi-coding-agent/mcp/oauth-flow");
const { discoverOAuthEndpoints, rfc9728ProtectedResourceMetadataUrl } = await import("@oh-my-pi/pi-coding-agent/mcp/oauth-discovery");
const { refreshManagedMcpOAuthCredential } = await import("@oh-my-pi/pi-coding-agent/mcp/oauth-credentials");
const { AuthStorage, SqliteAuthCredentialStore } = await import("@oh-my-pi/pi-coding-agent/session/auth-storage");
const { startAuthBroker } = await import("@oh-my-pi/pi-ai/auth-broker");
const { isDefinitiveOAuthFailure } = await import("@oh-my-pi/pi-ai/error");
const controller = new AbortController();
const send = (frame: unknown) => process.stdout.write(JSON.stringify(frame) + "\n");
process.once("SIGTERM", () => controller.abort());
let handled = false;
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on("line", line => {
  if (handled || Buffer.byteLength(line) > 128 * 1024) { process.exit(1); return; }
  handled = true;
  void (async () => {
    let storage: InstanceType<typeof AuthStorage> | undefined;
    let broker: ReturnType<typeof startAuthBroker> | undefined;
    let operation = "";
    try {
      const command = JSON.parse(line);
      operation = command?.type;
      if (!command || !["login", "refresh", "snapshot"].includes(command.type) || typeof command.serverUrl !== "string" || !["http:", "https:"].includes(new URL(command.serverUrl).protocol)) throw new Error();
      let credential = command.credential;
      const fetchImpl: typeof fetch = (url, options) => fetch(url, { ...options, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]) });
      if (command.type === "login") {
        const endpoints = await discoverOAuthEndpoints(command.serverUrl, undefined, rfc9728ProtectedResourceMetadataUrl(command.serverUrl), { fetch: fetchImpl, signal: controller.signal });
        if (!endpoints) throw new Error();
        const flow = new MCPOAuthFlow({ ...endpoints, callbackPort: 0, resource: endpoints.resource ?? command.serverUrl, stripSameOriginResource: !endpoints.resource, fetch: fetchImpl }, {
          signal: controller.signal,
          onAuth: info => send({ type: "auth", url: info.url }),
        });
        const tokens = await flow.login();
        credential = { type: "oauth", ...tokens, tokenUrl: endpoints.tokenUrl, authorizationUrl: flow.authorizationUrl,
          ...(flow.resolvedClientId ? { clientId: flow.resolvedClientId } : {}),
          ...(flow.registeredClientSecret ? { clientSecret: flow.registeredClientSecret } : {}),
          ...(endpoints.resource ? { resource: flow.resource } : {}),
        };
      } else {
        if (!credential || credential.type !== "oauth" || typeof credential.access !== "string" || typeof credential.refresh !== "string" || typeof credential.expires !== "number") throw new Error();
        if (command.type === "refresh") credential = { ...credential, ...await refreshManagedMcpOAuthCredential(credential, { serverUrl: command.serverUrl, signal: controller.signal }) };
      }
      if (controller.signal.aborted) throw new Error();
      const provider = mcpOAuthCredentialId(command.serverUrl, "default");
      const store = new SqliteAuthCredentialStore(new Database(":memory:"));
      await store.replaceAuthCredentials(provider, [credential]);
      storage = new AuthStorage(store);
      await storage.credentials.reload();
      const token = randomBytes(32).toString("base64url");
      broker = startAuthBroker({ storage, bind: "127.0.0.1:0", bearerTokens: [token], disableRefresher: true });
      const response = await fetch(broker.url + "/v1/snapshot", { headers: { authorization: "Bearer " + token }, signal: controller.signal });
      if (!response.ok) throw new Error();
      const snapshot = await response.json();
      await broker.close(); broker = undefined;
      storage.close(); storage = undefined;
      send({ type: "result", ok: true, provider, credential, snapshot });
    } catch (error) { send({ type: "result", ok: false, needsReauth: operation === "refresh" && isDefinitiveOAuthFailure(error instanceof Error ? error.message : "") }); }
    finally { await broker?.close().catch(() => undefined); storage?.close(); process.exit(0); }
  })();
});
input.once("close", () => { if (!handled) process.exit(1); });
