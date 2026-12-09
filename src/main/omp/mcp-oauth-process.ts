import { spawn as nodeSpawn } from "node:child_process";
import { isAbsolute } from "node:path";
import { z } from "zod";
import { nativeMcpOAuthCredentialSchema, type NativeMcpOAuthCommand, type NativeMcpOAuthResult } from "./mcp-oauth-manager.js";

const commandSchema = z.object({ type: z.enum(["login", "refresh", "snapshot"]), serverUrl: z.string().url().max(2000), credential: nativeMcpOAuthCredentialSchema.optional() }).strict();
const eventSchema = z.union([
  z.object({ type: z.literal("auth"), url: z.string().url().max(8192) }).strict(),
  z.object({ type: z.literal("result"), ok: z.literal(false), needsReauth: z.boolean().optional() }).strict(),
  z.object({ type: z.literal("result"), ok: z.literal(true), provider: z.string().max(3000), credential: nativeMcpOAuthCredentialSchema,
    snapshot: z.object({ generation: z.number().int().nonnegative(), credentials: z.array(z.unknown()).max(1) }).passthrough(),
  }).strict(),
]);

/** Managed Bun native OAuth flow, ephemeral native AuthStorage, private stdio only. */
export class OmpMcpOAuthProcess {
  private closed = false;
  private active = new Set<{ cancel(): void; done: Promise<NativeMcpOAuthResult> }>();
  constructor(private readonly options: { bunPath: string; helperPath: string; cwd: string; timeoutMs?: number; spawn?: typeof nodeSpawn }) {}
  async run(raw: NativeMcpOAuthCommand, signal: AbortSignal, onAuth?: (url: string) => Promise<void>): Promise<NativeMcpOAuthResult> {
    const command = commandSchema.parse(raw);
    if (this.closed || signal.aborted || this.active.size >= 4 || ![this.options.bunPath, this.options.helperPath, this.options.cwd].every(isAbsolute)) throw new Error("MCP OAuth 运行资源不可用。");
    const env: NodeJS.ProcessEnv = {};
    for (const key of ["PATH", "TMPDIR", "TMP", "TEMP", "SystemRoot", "WINDIR"]) if (process.env[key] !== undefined) env[key] = process.env[key];
    Object.assign(env, { HOME: this.options.cwd, USERPROFILE: this.options.cwd, PI_CONFIG_DIR: ".", PI_CODING_AGENT_DIR: this.options.cwd, XDG_CONFIG_HOME: this.options.cwd, XDG_CACHE_HOME: this.options.cwd });
    const child = (this.options.spawn ?? nodeSpawn)(this.options.bunPath, ["--no-env-file", this.options.helperPath], { cwd: this.options.cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let cancel!: () => void;
    const done = new Promise<NativeMcpOAuthResult>((resolve, reject) => {
      let output = "", invalid = false, result: NativeMcpOAuthResult | undefined, gotResult = false, authSeen = false, needsReauth = false;
      let auth = Promise.resolve(), killTimer: ReturnType<typeof setTimeout> | undefined;
      const stop = () => { invalid = true; child.kill("SIGTERM"); killTimer ??= setTimeout(() => child.kill("SIGKILL"), 2000); };
      cancel = stop;
      signal.addEventListener("abort", stop, { once: true });
      const timer = setTimeout(stop, this.options.timeoutMs ?? (command.type === "login" ? 6 * 60_000 : 60_000));
      child.stdout?.setEncoding("utf8");
      child.stdout?.on("data", chunk => {
        if (invalid) return;
        try {
          output += String(chunk);
          if (Buffer.byteLength(output) > 128 * 1024) throw new Error();
          let at: number;
          while ((at = output.indexOf("\n")) >= 0) {
            const event = eventSchema.parse(JSON.parse(output.slice(0, at))); output = output.slice(at + 1);
            if (gotResult) throw new Error();
            if (event.type === "auth") {
              if (authSeen || command.type !== "login" || !onAuth) throw new Error();
              authSeen = true;
              auth = onAuth(event.url).catch(() => { stop(); });
            } else {
              gotResult = true;
              if (!event.ok) { needsReauth = event.needsReauth === true; stop(); return; }
              if (event.provider !== "mcp_oauth:profile:default:" + command.serverUrl) { stop(); return; }
              result = { provider: event.provider, credential: event.credential, snapshot: event.snapshot };
            }
          }
        } catch { stop(); }
      });
      child.stderr?.on("data", () => undefined);
      child.stdin?.on("error", stop); child.stdout?.on("error", stop); child.stderr?.on("error", stop);
      child.once("error", () => { invalid = true; });
      child.once("close", code => {
        clearTimeout(timer); clearTimeout(killTimer); signal.removeEventListener("abort", stop);
        void auth.then(() => {
          if (invalid || code !== 0 || output.trim() || !result || signal.aborted) reject(Object.assign(new Error("MCP OAuth 授权执行失败或已取消。"), { needsReauth }));
          else resolve(result);
        });
      });
      if (!child.stdin || !child.stdout || !child.stderr) stop();
      else child.stdin.end(JSON.stringify(command) + "\n");
      if (signal.aborted) stop();
    });
    const operation = { cancel, done }; this.active.add(operation);
    try { return await done; } finally { this.active.delete(operation); }
  }
  async shutdown(): Promise<void> {
    this.closed = true;
    for (const operation of this.active) operation.cancel();
    await Promise.allSettled([...this.active].map(operation => operation.done));
  }
}
