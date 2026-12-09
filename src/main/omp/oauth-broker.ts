import { randomBytes } from "node:crypto";
import { AsyncSerialQueue } from "../async-serial-queue.js";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { parseOAuthProvider, type OmpOAuthProvider } from "./oauth-wire.js";

type CredentialProcess = {
  broker(method: "GET" | "POST", path: string): Promise<unknown>;
};
type Client = { sessionId: string; token: string; expires: number };
type Service = {
  provider: OmpOAuthProvider;
  server: Server;
  url: string;
  clients: Map<string, Client>;
  revoked: boolean;
};
type Reply = { status: number; body: unknown };
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Per-provider loopback gateway; the native broker remains inside its private helper. */
export class OmpOAuthBroker {
  private services = new Map<OmpOAuthProvider, Service>();
  private clients = new Map<string, Service>();
  private readonly queue = new AsyncSerialQueue();
  private closed = false;
  constructor(
    private readonly options: {
      getProcess(provider: OmpOAuthProvider): Promise<CredentialProcess>;
    },
  ) {}
  attach(
    sessionId: string,
    providerId: string,
  ): Promise<{ url: string; token: string }> {
    const provider = parseOAuthProvider(providerId);
    return this.serialize(async () => {
      if (this.closed || !sessionId || sessionId.length > 128)
        throw new Error("OAuth 会话授权无效。");
      await this.detachInternal(sessionId);
      await this.options.getProcess(provider);
      let service = this.services.get(provider);
      if (!service) {
        const server = createServer((request, response) => {
          void this.handle(service!, request, response);
        });
        service = {
          provider,
          server,
          url: "",
          clients: new Map(),
          revoked: false,
        };
        await new Promise<void>((resolve, reject) => {
          server.once("error", reject);
          server.listen(0, "127.0.0.1", () => {
            server.removeListener("error", reject);
            resolve();
          });
        });
        const address = server.address();
        if (!address || typeof address === "string")
          throw new Error("OAuth 本机服务启动失败。");
        service.url = `http://127.0.0.1:${address.port}`;
        this.services.set(provider, service);
      }
      const token = randomBytes(32).toString("base64url");
      service.clients.set(token, {
        sessionId,
        token,
        expires: Date.now() + 24 * 60 * 60_000,
      });
      this.clients.set(sessionId, service);
      return { url: service.url, token };
    });
  }
  detach(sessionId: string): Promise<void> {
    return this.serialize(() => this.detachInternal(sessionId));
  }
  revoke(providerId: string): Promise<void> {
    const provider = parseOAuthProvider(providerId);
    return this.serialize(async () => {
      const service = this.services.get(provider);
      if (service) await this.closeService(service);
    });
  }
  shutdown(): Promise<void> {
    return this.serialize(async () => {
      this.closed = true;
      for (const service of [...this.services.values()])
        await this.closeService(service);
    });
  }
  private async handle(
    service: Service,
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const send = (status: number, body: unknown) => {
      if (!response.destroyed) {
        response.writeHead(status, {
          "content-type": "application/json",
          "cache-control": "no-store",
        });
        response.end(JSON.stringify(body));
      }
    };
    // Native AuthBrokerClient probes health without a bearer. This response
    // contains no provider, account, token or access to the credential helper.
    if (
      !service.revoked &&
      request.method === "GET" &&
      request.url === "/v1/healthz" &&
      request.headers.host === new URL(service.url).host
    ) {
      send(200, { ok: true });
      return;
    }
    const token = request.headers.authorization?.match(
      /^Bearer ([a-zA-Z0-9_-]{43})$/,
    )?.[1];
    const client = token ? service.clients.get(token) : undefined;
    if (service.revoked || !client || client.expires <= Date.now()) {
      request.resume();
      send(401, { error: "OAuth client is unavailable" });
      return;
    }
    try {
      const url = new URL(request.url ?? "", service.url),
        path = url.pathname;
      if (
        request.headers.host !== new URL(service.url).host ||
        url.origin !== service.url
      )
        throw new Error();
      if (path === "/v1/snapshot/stream") {
        send(404, { error: "Stream unavailable" });
        return;
      }
      const refresh = path.match(/^\/v1\/credential\/(\d+)\/refresh$/);
      const read =
        request.method === "GET" &&
        [
          "/v1/healthz",
          "/v1/snapshot",
          "/v1/usage",
          "/v1/credentials/disabled",
        ].includes(path);
      const write = request.method === "POST" && refresh;
      const params = [...url.searchParams.keys()];
      const validQuery =
        path === "/v1/snapshot"
          ? params.every((key) => key === "wait")
          : refresh
            ? params.every((key) => key === "reason") &&
              (!url.searchParams.has("reason") ||
                url.searchParams.get("reason") === "auth-recovery")
            : params.length === 0;
      if (
        (!read && !write) ||
        !validQuery ||
        (write && Number(request.headers["content-length"] ?? 0) !== 0) ||
        request.headers["transfer-encoding"]
      ) {
        request.resume();
        send(403, { error: "OAuth request refused" });
        return;
      }
      const process = await this.options.getProcess(service.provider);
      let reply: Reply;
      if (refresh) {
        const snapshot = this.checkedReply(
          await process.broker("GET", "/v1/snapshot"),
          service.provider,
        );
        const entries = (snapshot.body as { credentials: { id: number }[] })
          .credentials;
        if (!entries.some((entry) => entry.id === Number(refresh[1]))) {
          send(403, { error: "OAuth request refused" });
          return;
        }
        reply = this.checkedReply(
          await process.broker("POST", path + url.search),
          service.provider,
        );
      } else
        reply = this.checkedReply(
          await process.broker("GET", path),
          service.provider,
        );
      if (service.revoked || service.clients.get(client.token) !== client) {
        send(401, { error: "OAuth client is unavailable" });
        return;
      }
      if (
        path === "/v1/snapshot" &&
        record(reply.body) &&
        typeof reply.body.generation === "number"
      ) {
        const etag = `"${reply.body.generation}"`;
        response.setHeader("etag", etag);
        if (request.headers["if-none-match"] === etag) {
          const wait = Math.min(
            Math.max(Number(url.searchParams.get("wait")) || 0, 0),
            1000,
          );
          if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
          if (!response.destroyed) {
            response.writeHead(304, { "cache-control": "no-store" });
            response.end();
          }
          return;
        }
      }
      send(reply.status, reply.body);
    } catch {
      send(503, { error: "OAuth service is unavailable" });
    }
  }
  private checkedReply(raw: unknown, provider: OmpOAuthProvider): Reply {
    if (
      !record(raw) ||
      !Number.isInteger(raw.status) ||
      !record(raw.body) ||
      Buffer.byteLength(JSON.stringify(raw)) > 128 * 1024
    )
      throw new Error();
    if (raw.status !== 200)
      return {
        status:
          Number(raw.status) >= 400 && Number(raw.status) < 600
            ? Number(raw.status)
            : 503,
        body: { error: "OAuth request failed" },
      };
    const entries = Array.isArray(raw.body.credentials)
      ? raw.body.credentials
      : raw.body.entry
        ? [raw.body.entry]
        : [];
    if (
      entries.length > 1 ||
      entries.some(
        (entry) =>
          !record(entry) ||
          entry.provider !== provider ||
          !Number.isSafeInteger(entry.id) ||
          !record(entry.credential) ||
          entry.credential.type !== "oauth" ||
          typeof entry.credential.access !== "string" ||
          entry.credential.refresh !== "__remote__",
      )
    )
      throw new Error();
    return { status: 200, body: raw.body };
  }
  private async detachInternal(sessionId: string): Promise<void> {
    const service = this.clients.get(sessionId);
    if (!service) return;
    this.clients.delete(sessionId);
    for (const [token, client] of service.clients)
      if (client.sessionId === sessionId) service.clients.delete(token);
    if (!service.clients.size) await this.closeService(service);
  }
  private async closeService(service: Service): Promise<void> {
    service.revoked = true;
    for (const client of service.clients.values())
      this.clients.delete(client.sessionId);
    service.clients.clear();
    this.services.delete(service.provider);
    service.server.closeAllConnections();
    await new Promise<void>((resolve) => service.server.close(() => resolve()));
  }
  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    return this.queue.run(operation);
  }
}
