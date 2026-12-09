import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { z } from "zod";
import type { NativeMcpOAuthResult } from "./mcp-oauth-manager.js";

type Target = { name: string; url: string };
type Upstream = { url: string; token: string };
type Service = { server: Server; url: string; token: string; targets: Target[]; upstream?: Upstream; closed: boolean; generation: number; observed: string };
const rowSchema = z.object({ id: z.number().int().positive(), provider: z.string(), identityKey: z.string().nullable().optional(), rotatesInMs: z.number().nullable().optional(), blocks: z.array(z.unknown()).optional(),
  credential: z.object({ type: z.literal("oauth"), access: z.string().min(1), refresh: z.literal("__remote__"), expires: z.number().finite() }).passthrough(),
}).strict();
const snapshotSchema = z.object({ generation: z.number().int(), generatedAt: z.number(), serverNowMs: z.number(), refresher: z.unknown(), credentials: z.array(rowSchema).max(100) }).strict();

/** One native-protocol credential gateway per OMP session; no model or MCP execution here. */
export class OmpSessionCredentialBroker {
  private sessions = new Map<string, Service>();
  private closed = false;
  constructor(private readonly options: { snapshot(name: string, url: string, refresh?: boolean): Promise<NativeMcpOAuthResult["snapshot"] | null> }) {}
  async attach(sessionId: string, targets: Target[], upstream?: Upstream): Promise<Upstream> {
    if (this.closed || this.sessions.has(sessionId) || targets.length > 100) throw new Error("会话凭据服务不可用。");
    const service: Service = { server: createServer(), url: "", token: randomBytes(32).toString("base64url"), targets: targets.map(target => ({ ...target })), upstream, closed: false, generation: 0, observed: "" };
    service.server.on("request", (request, response) => { void this.handle(service, request, response); });
    await new Promise<void>((resolve, reject) => {
      service.server.once("error", reject);
      service.server.listen(0, "127.0.0.1", () => { service.server.removeListener("error", reject); resolve(); });
    });
    const address = service.server.address();
    if (!address || typeof address === "string") throw new Error("会话凭据服务启动失败。");
    service.url = "http://127.0.0.1:" + address.port;
    if (this.closed) { await this.close(service); throw new Error("会话凭据服务已关闭。"); }
    this.sessions.set(sessionId, service);
    return { url: service.url, token: service.token };
  }
  private async upstream(service: Service, method: "GET" | "POST", path: string): Promise<any> {
    if (!service.upstream) return null;
    const response = await fetch(service.upstream.url + path, { method, headers: { authorization: "Bearer " + service.upstream.token }, redirect: "error", signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error();
    const text = await response.text();
    if (Buffer.byteLength(text) > 128 * 1024) throw new Error();
    return JSON.parse(text);
  }
  private async snapshot(service: Service) {
    const native = await this.upstream(service, "GET", "/v1/snapshot");
    const base = native ? snapshotSchema.parse(native) : { generation: 0, generatedAt: Date.now(), serverNowMs: Date.now(), refresher: { enabled: false, intervalMs: 60_000, skewMs: 300_000, nextSweepInMs: 0 }, credentials: [] };
    const rows = [...base.credentials];
    for (const [index, target] of service.targets.entries()) {
      const snapshot = await this.options.snapshot(target.name, target.url);
      if (!snapshot) continue;
      const checked = snapshotSchema.parse(snapshot);
      if (checked.credentials.length !== 1 || checked.credentials[0].provider !== "mcp_oauth:profile:default:" + target.url) throw new Error();
      const id = 1_000_000_000 + index;
      if (rows.some(row => row.id === id)) throw new Error();
      rows.push({ ...checked.credentials[0], id });
    }
    const observed = JSON.stringify(rows);
    if (observed !== service.observed) { service.observed = observed; service.generation++; }
    return { ...base, generation: service.generation, generatedAt: Date.now(), serverNowMs: Date.now(), credentials: rows };
  }
  private async handle(service: Service, request: IncomingMessage, response: ServerResponse): Promise<void> {
    const send = (status: number, body: unknown) => {
      if (!response.destroyed) { response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }); response.end(JSON.stringify(body)); }
    };
    request.resume();
    if (service.closed || request.headers.host !== new URL(service.url).host) { send(401, { error: "Credential client unavailable" }); return; }
    if (request.method === "GET" && request.url === "/v1/healthz") { send(200, { ok: true }); return; }
    if (request.headers.authorization !== "Bearer " + service.token) { send(401, { error: "Credential client unavailable" }); return; }
    try {
      const url = new URL(request.url ?? "", service.url);
      if (url.origin !== service.url || request.headers["transfer-encoding"] || Number(request.headers["content-length"] ?? 0) !== 0) throw new Error();
      const refresh = url.pathname.match(/^\/v1\/credential\/(\d+)\/refresh$/);
      const parameters = [...url.searchParams.keys()];
      let body: unknown;
      if (request.method === "GET" && url.pathname === "/v1/snapshot" && parameters.every(key => key === "wait")) {
        body = await this.snapshot(service);
      } else if (request.method === "POST" && refresh && parameters.every(key => key === "reason") && (!parameters.length || url.searchParams.get("reason") === "auth-recovery")) {
        const id = Number(refresh[1]), index = id - 1_000_000_000, target = service.targets[index];
        if (target) {
          const snapshot = await this.options.snapshot(target.name, target.url, true);
          if (!snapshot) { send(403, { error: "Credential request refused" }); return; }
          const checked = snapshotSchema.parse(snapshot);
          if (checked.credentials.length !== 1 || checked.credentials[0].provider !== "mcp_oauth:profile:default:" + target.url) throw new Error();
          const { rotatesInMs: _rotates, blocks: _blocks, ...row } = checked.credentials[0];
          body = { entry: { ...row, id } };
        } else {
          const snapshot = await this.snapshot(service);
          if (!snapshot.credentials.some(row => row.id === id && row.id < 1_000_000_000)) { send(403, { error: "Credential request refused" }); return; }
          const upstream = await this.upstream(service, "POST", url.pathname + url.search);
          const entry = rowSchema.parse(upstream?.entry);
          if (entry.id !== id || !snapshot.credentials.some(row => row.id === id && row.provider === entry.provider)) throw new Error();
          body = { entry };
        }
      } else if (request.method === "GET" && !parameters.length && ["/v1/usage", "/v1/credentials/disabled"].includes(url.pathname)) {
        body = await this.upstream(service, "GET", url.pathname) ?? { generatedAt: Date.now(), ...(url.pathname === "/v1/usage" ? { reports: [] } : { disabled: [] }) };
      } else { send(url.pathname === "/v1/snapshot/stream" ? 404 : 403, { error: "Credential request refused" }); return; }
      if (service.closed) { send(401, { error: "Credential client unavailable" }); return; }
      send(200, body);
    } catch { send(503, { error: "Credential service unavailable" }); }
  }
  async detach(sessionId: string): Promise<void> {
    const service = this.sessions.get(sessionId);
    this.sessions.delete(sessionId);
    if (service) await this.close(service);
  }
  private async close(service: Service): Promise<void> {
    service.closed = true; service.server.closeAllConnections();
    await new Promise<void>(resolve => service.server.close(() => resolve()));
  }
  async shutdown(): Promise<void> {
    this.closed = true;
    await Promise.all([...this.sessions.keys()].map(sessionId => this.detach(sessionId)));
  }
}
