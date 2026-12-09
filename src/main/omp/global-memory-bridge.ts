import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { globalMemoryRequestSchema, MEMORY_LEARNING_TIMEOUT_MS, memoryManagementIntent, preferenceUserText, type GlobalMemoryHooks } from "../../shared/global-memory";
import { GlobalMemoryProcess } from "./global-memory-process";

type Receipt = { text: string; version: number; expires: number; learned: boolean; explicit?: boolean; lease?: number };
type Capability = { session: string; generation: string; scope: string; recallOnly: boolean; receipts: Map<string, Receipt>; pending: number; controller: AbortController };

/** Scope every operation to committed SDK binding facts; an unbound local profile is separate. */
export class GlobalMemoryBridge implements GlobalMemoryHooks {
  private server?: Server;
  private url = "";
  private readonly capabilities = new Map<string, Capability>();
  private readonly registrations = new Map<string, { generation: string; scope: string | null; stale: boolean }>();
  private readonly learningWindows = new Map<string, { since: number; count: number }>();
  private readonly unsubscribe?: () => void;
  private allow: () => boolean = () => true;
  setPolicy(allow: () => boolean) { this.allow = allow; }
  invalidate() {
    for (const cap of this.capabilities.values()) cap.controller.abort();
    this.capabilities.clear();
    for (const entry of this.registrations.values()) entry.stale = true;
  }
  constructor(private readonly process: Pick<GlobalMemoryProcess, "run" | "close">,
    private readonly identity: () => string | null, subscribe?: (changed: () => void) => () => void) {
    this.unsubscribe = subscribe?.(() => this.refreshIdentity());
  }
  private refreshIdentity() {
    const scope = this.identity();
    for (const entry of this.registrations.values()) if (entry.scope !== scope) entry.stale = true;
    for (const [token, cap] of this.capabilities) if (this.registrations.get(cap.session)?.stale) {
      cap.controller.abort(); this.capabilities.delete(token);
    }
  }
  needsRestart(session: string, generation: string) {
    this.refreshIdentity();
    const entry = this.registrations.get(session);
    return entry?.generation === generation && entry.stale;
  }
  async start() {
    const server = createServer(async (request, response) => {
      this.refreshIdentity();
      const token = request.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
      const cap = token ? this.capabilities.get(token) : undefined;
      const current = () => !!cap && this.capabilities.get(token!) === cap && cap.scope === this.identity();
      const finish = (status: number, result: unknown) => {
        if (!response.destroyed) response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(result));
      };
      if (!current() || !cap || cap.pending >= 2 || request.method !== "POST" || request.url !== "/memory" ||
          request.headers.origin !== undefined || request.headers.host !== new URL(this.url).host)
        return finish(403, { error: "Global memory authorization expired" });
      cap.pending++;
      const disconnected = new AbortController();
      response.once("close", () => { if (!response.writableEnded) disconnected.abort(); });
      request.setTimeout(5000, () => request.destroy());
      try {
        let body = "";
        request.setEncoding("utf8");
        for await (const chunk of request) { body += chunk; if (Buffer.byteLength(body) > 64000) throw new Error(); }
        const params = globalMemoryRequestSchema.parse(JSON.parse(body));
        if (!current()) throw new Error();
        if (cap.recallOnly && params.action !== "prepare") return finish(403, { error: "Global memory recall only" });
        if (!this.allow() && ["prepare", "learning", "learn", "beginSave", "save"].includes(params.action)) {
          if (params.action === "prepare") {
            const text = preferenceUserText(params.text);
            const existing = params.receipt ? cap.receipts.get(params.receipt) : undefined;
            if (params.receipt && existing?.text !== text) throw new Error("User turn expired");
            const receipt = params.receipt ?? randomUUID();
            if (!existing && cap.receipts.size >= 4) cap.receipts.delete(cap.receipts.keys().next().value!);
            cap.receipts.set(receipt, { text, version: 0, expires: Date.now() + 1800000, learned: false });
            return finish(200, { enabled: false, version: 0, receipt, items: [], known: [] });
          }
          throw new Error("Global memory disabled");
        }
        for (const [id, receipt] of cap.receipts) if (receipt.expires < Date.now()) cap.receipts.delete(id);
        const run = (command: unknown) => this.process.run(cap.scope, command, current, AbortSignal.any([cap.controller.signal, disconnected.signal]));
        let result: unknown;
        if (params.action === "prepare") {
          const text = preferenceUserText(params.text);
          const existing = params.receipt ? cap.receipts.get(params.receipt) : undefined;
          if (params.receipt && (!existing || existing.text !== text || existing.learned || existing.lease)) throw new Error("User turn expired");
          const data = await run({ operation: "recall", text, ...(params.contextual && { contextual: true }),
            ...(cap.recallOnly && { includeKnown: false }) }) as { version: number };
          if (!current()) throw new Error();
          const receipt = params.receipt ?? randomUUID();
          if (!existing && cap.receipts.size >= 4) {
            const oldest = [...cap.receipts].find(([, entry]) => !entry.lease || entry.lease < Date.now());
            if (!oldest) throw new Error("Global memory busy");
            cap.receipts.delete(oldest[0]);
          }
          cap.receipts.set(receipt, { text, version: data.version, expires: Date.now() + 1800000, learned: false, explicit: existing?.explicit });
          result = { ...data, receipt };
        } else if (params.action === "beginSave") {
          const latest = [...cap.receipts.entries()].at(-1);
          if (!latest || latest[1].text !== preferenceUserText(params.text) || latest[1].learned || latest[1].lease)
            throw new Error("User turn expired");
          latest[1].explicit = true;
          if (params.includeKnown) {
            const context = await run({ operation: "write-context" }) as { known: unknown };
            result = { receipt: latest[0], known: context.known };
          } else result = { receipt: latest[0] };
        } else {
          const receipt = cap.receipts.get(params.receipt);
          if (!receipt) throw new Error("User turn expired");
          if (params.action === "save") {
            if (!receipt.explicit || [...cap.receipts.keys()].at(-1) !== params.receipt)
              throw new Error("User turn expired");
            result = await run({ operation: "save", session: cap.session, text: receipt.text,
              version: receipt.version, preference: params.preference, priorSource: params.priorSource });
          } else if (params.action === "list") {
            if (memoryManagementIntent(receipt.text)?.operation !== "list") throw new Error("Memory inspection must be requested");
            result = await run({ operation: "list", offset: params.offset ?? 0 });
          } else if (params.action === "learning") {
            const now = Date.now();
            const active = [...this.capabilities.values()].flatMap(entry => [...entry.receipts.values()]).filter(entry => (entry.lease ?? 0) > now).length;
            const previous = this.learningWindows.get(cap.scope);
            const window = previous && previous.since > now - 600000 ? previous : { since: now, count: 0 };
            const granted = !receipt.learned && !receipt.explicit && !receipt.lease && active < 2 && window.count < 12;
            if (granted) {
              receipt.lease = now + MEMORY_LEARNING_TIMEOUT_MS + 5000; window.count++;
              if (this.learningWindows.size >= 64) this.learningWindows.delete(this.learningWindows.keys().next().value!);
              this.learningWindows.set(cap.scope, window);
            }
            result = { granted };
          } else if (params.action === "learn") {
            if (receipt.learned) throw new Error("User turn already learned");
            if (!receipt.lease || receipt.lease < Date.now()) throw new Error("Learning lease expired");
            receipt.learned = true;
            receipt.lease = undefined;
            result = params.preferences.length
              ? await run({ operation: "learn", session: cap.session, text: receipt.text, version: receipt.version, preferences: params.preferences })
              : { stored: 0 };
          } else {
            const intent = memoryManagementIntent(receipt.text);
            if (intent?.operation !== params.operation) throw new Error("Explicit memory request required");
            if (params.operation === "forget" && !params.id) throw new Error("Memory id required");
            result = await run({ operation: params.operation, ...(params.id ? { id: params.id, target: intent.target } : {}) });
          }
        }
        if (!current()) throw new Error();
        if (result && typeof result === "object" && "enabled" in result && typeof result.enabled === "boolean")
          result = { ...result, enabled: this.allow() && result.enabled };
        finish(200, result);
      } catch { finish(400, { error: "Global memory unavailable or request expired" }); }
      finally { cap.pending--; }
    });
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", () => resolve()); });
    this.server = server;
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Global memory server unavailable");
    this.url = `http://127.0.0.1:${address.port}`;
    server.unref();
  }
  issue(session: string, generation: string, recallOnly = false) {
    this.revoke(session);
    const scope = this.identity();
    this.registrations.set(session, { generation, scope, stale: false });
    if (!this.server || !scope) return null;
    const token = randomBytes(32).toString("hex");
    this.capabilities.set(token, { session, generation, scope, recallOnly, receipts: new Map(), pending: 0, controller: new AbortController() });
    return { url: this.url, token };
  }
  revoke(session: string, generation?: string) {
    for (const [token, cap] of this.capabilities) if (cap.session === session && (!generation || cap.generation === generation)) {
      cap.controller.abort(); this.capabilities.delete(token);
    }
    if (!generation || this.registrations.get(session)?.generation === generation) this.registrations.delete(session);
  }
  async close() {
    for (const cap of this.capabilities.values()) cap.controller.abort();
    this.capabilities.clear();
    this.registrations.clear();
    this.unsubscribe?.();
    const server = this.server; this.server = undefined;
    server?.closeAllConnections();
    if (server) await new Promise<void>(resolve => server.close(() => resolve()));
    await this.process.close();
  }
}
