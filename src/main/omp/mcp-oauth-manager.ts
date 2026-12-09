import { createHash } from "node:crypto";
import { z } from "zod";
import type { CredentialStore } from "../credential-store.js";
import type { McpOAuthStatus } from "../../shared/mcp.js";
import type { OmpMcpOAuthAccess } from "./capabilities-adapter.js";

const secret = z.string().max(16_384).refine(value => !/[\u0000\r\n]/.test(value));
export const nativeMcpOAuthCredentialSchema = z.object({
  type: z.literal("oauth"), access: secret.refine(value => !!value), refresh: secret,
  expires: z.number().finite().nonnegative(), tokenUrl: z.string().url().optional(),
  clientId: secret.optional(), clientSecret: secret.optional(), resource: z.string().url().optional(),
  authorizationUrl: z.string().url().optional(),
}).strict();
export type NativeMcpOAuthCredential = z.infer<typeof nativeMcpOAuthCredentialSchema>;
export type NativeMcpOAuthCommand = { type: "login" | "refresh" | "snapshot"; serverUrl: string; credential?: NativeMcpOAuthCredential };
export type NativeMcpOAuthResult = { provider: string; credential: NativeMcpOAuthCredential; snapshot: { generation: number; credentials: unknown[]; [key: string]: unknown } };
const storedSchema = z.object({ url: z.string().url(), credential: nativeMcpOAuthCredentialSchema, needsReauth: z.boolean().optional() }).strict();
type Operation = { controller: AbortController; done: Promise<void> };
const key = (name: string) => "mcp-oauth." + createHash("sha256").update(name).digest("hex").slice(0, 40);

/** Status is derived from native config and the OS vault; there is no second MCP catalog. */
export class OmpMcpOAuthManager implements OmpMcpOAuthAccess {
  private operations = new Map<string, Operation>();
  private refreshes = new Map<string, Promise<NativeMcpOAuthCredential | null>>();
  private snapshots = new Map<string, { source: string; result: Promise<NativeMcpOAuthResult["snapshot"]> }>();
  private errors = new Map<string, McpOAuthStatus>();
  private epochs = new Map<string, number>();
  private revoking = new Set<string>();
  private closed = false;
  constructor(private readonly options: {
    credentials: Pick<CredentialStore, "get" | "set" | "delete">;
    run(command: NativeMcpOAuthCommand, signal: AbortSignal, onAuth?: (url: string) => Promise<void>): Promise<NativeMcpOAuthResult>;
    openExternal(url: string): Promise<unknown>;
    isCurrent?(name: string, url: string): Promise<boolean>;
    changed?(): Promise<void>;
  }) {}
  private async read(name: string, url: string): Promise<NativeMcpOAuthCredential | null> {
    const epoch = this.epochs.get(name);
    if (this.closed || this.revoking.has(name)) return null;
    const raw = await this.options.credentials.get(key(name));
    if (this.closed || this.revoking.has(name) || this.epochs.get(name) !== epoch) return null;
    if (!raw) return null;
    try {
      const value = storedSchema.parse(JSON.parse(raw));
      if (value.url !== url) return null;
      if (value.needsReauth) { this.errors.set(name, { status: "needs_reauth", detail: "MCP OAuth 授权已失效，请重新登录。" }); return null; }
      return value.credential;
    }
    catch { throw new Error("MCP OAuth 本地凭据记录无效，请重新授权。"); }
  }
  async status(name: string, url: string): Promise<McpOAuthStatus> {
    if (this.operations.has(name)) return { status: "authorizing" };
    try {
      const credential = await this.read(name, url);
      if (credential && (credential.expires > Date.now() || credential.refresh && credential.tokenUrl)) return { status: "logged_in" };
      if (credential) return { status: "needs_reauth", detail: "授权已过期，请重新登录。" };
      return this.errors.get(name) ?? { status: "logged_out" };
    } catch { return { status: "error", detail: "本地凭据文件不可用，无法读取 MCP OAuth 授权。" }; }
  }
  async login(name: string, url: string): Promise<void> {
    if (this.closed || this.revoking.has(name) || this.operations.has(name)) throw new Error("已有 MCP OAuth 授权正在进行或应用正在退出。");
    this.epochs.set(name, (this.epochs.get(name) ?? 0) + 1);
    const operation: Operation = { controller: new AbortController(), done: Promise.resolve() };
    this.operations.set(name, operation);
    operation.done = (async () => {
      try {
        await this.options.credentials.get(key(name));
        const result = await this.options.run({ type: "login", serverUrl: url }, operation.controller.signal, async raw => {
          const target = new URL(raw);
          if (!["https:", "http:"].includes(target.protocol) || target.username || target.password || operation.controller.signal.aborted) throw new Error();
          await this.options.openExternal(target.toString());
        });
        const credential = nativeMcpOAuthCredentialSchema.parse(result.credential);
        if (result.provider !== "mcp_oauth:profile:default:" + url || operation.controller.signal.aborted || this.closed
          || this.options.isCurrent && !await this.options.isCurrent(name, url)) return;
        await this.options.changed?.();
        if (operation.controller.signal.aborted) return;
        const old = await this.options.credentials.get(key(name));
        await this.options.credentials.set(key(name), JSON.stringify({ url, credential }));
        if (operation.controller.signal.aborted) {
          if (old) await this.options.credentials.set(key(name), old);
          else await this.options.credentials.delete(key(name));
          return;
        }
        this.errors.delete(name);
      } catch {
        if (!operation.controller.signal.aborted) this.errors.set(name, { status: "error", detail: "MCP OAuth 授权失败，请检查服务器并重试。" });
      } finally { if (this.operations.get(name) === operation) this.operations.delete(name); }
    })();
    await operation.done;
  }
  async cancel(name: string): Promise<void> {
    const operation = this.operations.get(name);
    operation?.controller.abort(); await operation?.done;
    this.errors.delete(name);
  }
  async forget(name: string): Promise<void> {
    this.epochs.set(name, (this.epochs.get(name) ?? 0) + 1);
    this.revoking.add(name);
    try {
      await this.cancel(name);
      await this.refreshes.get(name)?.catch(() => undefined);
      await this.options.changed?.();
      await this.options.credentials.delete(key(name));
      this.snapshots.delete(name);
      this.errors.delete(name);
    } finally { this.revoking.delete(name); }
  }
  async access(name: string, url: string): Promise<string | null> {
    return (await this.resolve(name, url))?.access ?? null;
  }
  async snapshot(name: string, url: string, refresh = false): Promise<NativeMcpOAuthResult["snapshot"] | null> {
    const epoch = this.epochs.get(name);
    const credential = refresh ? await this.resolve(name, url, true) : await this.read(name, url);
    if (!credential) return null;
    const source = JSON.stringify({ url, credential });
    let cached = this.snapshots.get(name);
    if (cached?.source !== source) {
      const result = (async () => {
        const result = await this.options.run({ type: "snapshot", serverUrl: url, credential }, new AbortController().signal);
        if (result.provider !== "mcp_oauth:profile:default:" + url || result.snapshot.credentials.length !== 1) throw new Error("MCP OAuth 凭据快照无效。");
        const row = z.object({ id: z.number().int().positive(), provider: z.literal(result.provider), credential: z.object({ type: z.literal("oauth"), access: z.string(), refresh: z.literal("__remote__"), expires: z.number().finite() }).passthrough() }).passthrough().parse(result.snapshot.credentials[0]);
        const { type, access, expires } = row.credential;
        return { ...result.snapshot, credentials: [{ ...row, credential: { type, access, expires, refresh: "__remote__", ...(credential.tokenUrl ? { tokenUrl: credential.tokenUrl } : {}) } }] };
      })();
      cached = { source, result }; this.snapshots.set(name, cached);
      void result.catch(() => { if (this.snapshots.get(name) === cached) this.snapshots.delete(name); });
    }
    const result = await cached.result;
    if (this.closed || this.revoking.has(name) || this.epochs.get(name) !== epoch) return null;
    return structuredClone(result);
  }
  private async resolve(name: string, url: string, force = false): Promise<NativeMcpOAuthCredential | null> {
    if (this.closed) throw new Error("MCP OAuth 服务已关闭。");
    const epoch = this.epochs.get(name);
    if (this.operations.has(name)) {
      const previous = await this.read(name, url);
      return previous && previous.expires > Date.now() ? previous : null;
    }
    const pending = this.refreshes.get(name);
    if (pending) { await pending; return this.read(name, url); }
    const credential = await this.read(name, url);
    const raced = this.refreshes.get(name);
    if (raced) { await raced; return this.read(name, url); }
    if (!credential) return null;
    if (!force && credential.expires > Date.now() + 300_000) return credential;
    if (!credential.refresh || !credential.tokenUrl) return credential.expires > Date.now() ? credential : null;
    const refreshed = (async () => {
      const result = await this.options.run({ type: "refresh", serverUrl: url, credential }, new AbortController().signal);
      const next = nativeMcpOAuthCredentialSchema.parse(result.credential);
      if (this.closed || this.revoking.has(name) || this.epochs.get(name) !== epoch || result.provider !== "mcp_oauth:profile:default:" + url || this.options.isCurrent && !await this.options.isCurrent(name, url)) return null;
      await this.options.credentials.set(key(name), JSON.stringify({ url, credential: next }));
      return next;
    })();
    this.refreshes.set(name, refreshed);
    try { return await refreshed; }
    catch (error) {
      if (error && typeof error === "object" && "needsReauth" in error && error.needsReauth === true && !this.closed && !this.revoking.has(name) && this.epochs.get(name) === epoch) {
        await this.options.credentials.set(key(name), JSON.stringify({ url, credential, needsReauth: true }));
        this.errors.set(name, { status: "needs_reauth", detail: "MCP OAuth 授权已失效，请重新登录。" });
      }
      throw new Error("MCP OAuth 续期失败，请重新授权或稍后重试。");
    }
    finally { if (this.refreshes.get(name) === refreshed) this.refreshes.delete(name); }
  }
  async shutdown(): Promise<void> {
    this.closed = true;
    for (const operation of this.operations.values()) operation.controller.abort();
    await Promise.allSettled([...this.operations.values()].map(operation => operation.done));
    await Promise.allSettled([...this.refreshes.values()]);
    this.snapshots.clear();
  }
}
