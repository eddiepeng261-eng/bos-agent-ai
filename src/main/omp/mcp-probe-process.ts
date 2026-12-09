import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import { isAbsolute } from "node:path";
import { z } from "zod";
import { mcpProbeResultSchema, type McpProbeResult } from "../../shared/mcp.js";
import { scheduledReadQuerySchema, type ScheduledReadQuery } from "../../shared/scheduled-read-query.js";

const values = z.record(z.string().max(120), z.string().max(20_000));
export const ompMcpProbeTargetSchema = z.object({
  name: z.string().min(1).max(200),
  config: z.object({
    type: z.enum(["stdio", "http"]),
    command: z.string().min(1).max(500).optional(),
    args: z.array(z.string().max(500)).max(50).optional(),
    url: z.string().url().max(2000).optional(),
    env: values.optional(),
    headers: values.optional(),
    envLiteralKeys: z.array(z.string().max(120)).max(1000).optional(),
    headerLiteralKeys: z.array(z.string().max(120)).max(1000).optional(),
    headerPolicy: z.literal("origin-locked").optional(),
  }).strict().superRefine((config, ctx) => {
    if (config.type === "stdio" ? !config.command : !config.url) ctx.addIssue({ code: "custom", message: "MCP 服务器地址或命令无效。" });
  }),
  environment: values,
}).strict();
export type OmpMcpProbeTarget = z.infer<typeof ompMcpProbeTargetSchema>;
const queryResultSchema = z.union([
  z.strictObject({ ok: z.literal(true), evidence: z.string().trim().min(1).max(24_000) }),
  z.strictObject({ ok: z.literal(false) }),
]);

/** Runs the locked OMP native client in managed Bun; no model or persistent MCP state. */
export class OmpMcpProbeProcess {
  private closed = false;
  private active = new Set<{ cancel(): void; done: Promise<unknown> }>();
  constructor(private readonly options: {
    bunPath: string; helperPath: string; cwd: string; timeoutMs?: number;
    spawn?: typeof nodeSpawn;
  }) {}

  async probe(raw: OmpMcpProbeTarget): Promise<McpProbeResult> {
    return this.run(raw, mcpProbeResultSchema, reason => ({
      ok: false,
      reason: reason ?? "unavailable",
    }), undefined, undefined);
  }

  async readQuery(raw: OmpMcpProbeTarget, input: ScheduledReadQuery, signal: AbortSignal): Promise<string> {
    const query = scheduledReadQuerySchema.parse(input);
    if (raw.config.type !== "http" || raw.name !== query.server)
      throw new Error("The scheduled MCP query target is invalid");
    const result = await this.run<z.infer<typeof queryResultSchema>>(raw, queryResultSchema, () => ({ ok: false }), query, signal);
    if (!result.ok || signal.aborted) throw new Error("The scheduled MCP query failed");
    return result.evidence;
  }

  private async run<T>(raw: OmpMcpProbeTarget, schema: z.ZodType<T>, failure: (reason?: "cancelled" | "timedOut") => T,
    query: ScheduledReadQuery | undefined, signal: AbortSignal | undefined): Promise<T> {
    const target = ompMcpProbeTargetSchema.parse(raw);
    if (signal?.aborted) return failure();
    if (this.closed || this.active.size >= 4) throw new Error("MCP 测试进程已关闭或已有测试正在进行。");
    if (![this.options.bunPath, this.options.helperPath, this.options.cwd].every(isAbsolute)) throw new Error("MCP 测试运行资源无效。");
    const env: NodeJS.ProcessEnv = {};
    for (const key of ["PATH", "PATHEXT", "TMPDIR", "TMP", "TEMP", "SystemRoot", "WINDIR"]) {
      if (process.env[key] !== undefined) env[key] = process.env[key];
    }
    Object.assign(env, {
      HOME: this.options.cwd, USERPROFILE: this.options.cwd, PI_CONFIG_DIR: ".",
      PI_CODING_AGENT_DIR: this.options.cwd, XDG_CONFIG_HOME: this.options.cwd,
      XDG_CACHE_HOME: this.options.cwd,
    });
    const timeoutMs = this.options.timeoutMs ?? 10_000;
    let child: ChildProcess;
    try {
      child = (this.options.spawn ?? nodeSpawn)(this.options.bunPath,
        ["--no-env-file", this.options.helperPath], { cwd: this.options.cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    } catch { return failure(); }
    let cancel!: () => void;
    const done = new Promise<T>(resolve => {
      let output = "", invalid = false, timedOut = false, cancelled = false;
      let killTimer: ReturnType<typeof setTimeout> | undefined;
      const stop = () => {
        child.kill("SIGTERM");
        killTimer ??= setTimeout(() => child.kill("SIGKILL"), 2000);
      };
      cancel = () => { cancelled = true; stop(); };
      const timer = setTimeout(() => { timedOut = true; stop(); }, timeoutMs + 5000);
      child.stdout?.setEncoding("utf8");
      child.stdout?.on("data", chunk => {
        if (invalid) return;
        output += String(chunk);
        if (Buffer.byteLength(output) > 1024 * 1024) { invalid = true; stop(); }
      });
      // Raw upstream diagnostics can contain credentials or server payloads.
      child.stderr?.on("data", () => undefined);
      child.stdin?.on("error", () => { invalid = true; stop(); });
      child.stdout?.on("error", () => { invalid = true; stop(); });
      child.stderr?.on("error", () => { invalid = true; stop(); });
      child.once("error", () => { invalid = true; });
      child.once("close", code => {
        clearTimeout(timer);
        clearTimeout(killTimer);
        if (cancelled || timedOut || invalid || code !== 0) {
          resolve(failure(cancelled ? "cancelled" : timedOut ? "timedOut" : undefined));
          return;
        }
        try {
          // A server may echo a credential into its name, version or tool names.
          const secrets = Object.values(target.environment).filter(Boolean);
          for (const key of target.config.headerLiteralKeys ?? []) {
            if (!query && key.toLowerCase() !== "authorization") continue;
            const value = target.config.headers?.[key];
            if (value) secrets.push(value);
          }
          for (const secret of [...secrets]) {
            if (/^Bearer\s+\S/i.test(secret)) secrets.push(secret.replace(/^Bearer\s+/i, ""));
          }
          const parsed: unknown = JSON.parse(output);
          const redacted = JSON.stringify(parsed, (key, value: unknown) =>
            key !== "reason" && typeof value === "string"
              ? secrets.reduce((text, secret) => text.split(secret).join("[REDACTED]"), value)
              : value);
          resolve(schema.parse(JSON.parse(redacted)));
        } catch { resolve(failure()); }
      });
      if (!child.stdin || !child.stdout || !child.stderr) { invalid = true; stop(); }
      else child.stdin.end(JSON.stringify({ ...target, timeoutMs, ...(query ? { query } : {}) }) + "\n");
    });
    const operation = { cancel, done };
    this.active.add(operation);
    if (signal?.aborted) cancel();
    else signal?.addEventListener("abort", cancel, { once: true });
    try { return await done; }
    finally { signal?.removeEventListener("abort", cancel); this.active.delete(operation); }
  }

  async shutdown(): Promise<void> {
    this.closed = true;
    for (const operation of this.active) operation.cancel();
    await Promise.all([...this.active].map(operation => operation.done));
  }
}
