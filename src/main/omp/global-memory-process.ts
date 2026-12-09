import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { OmpRuntimePaths } from "./process-contract";

/** Managed Bun executes the native Mnemopi store outside Chat's read-only process. */
export class GlobalMemoryProcess {
  private queue: Promise<unknown> = Promise.resolve();
  private pending = 0;
  private closed = false;
  private active?: ReturnType<typeof spawn>;
  constructor(private readonly runtime: OmpRuntimePaths, private readonly root: string) {}
  run(scope: string, command: unknown, current: () => boolean, signal?: AbortSignal): Promise<unknown> {
    if (this.closed || this.pending >= 8) return Promise.reject(new Error("Global memory busy or closed"));
    this.pending++;
    const operation = this.queue.catch(() => undefined).then(async () => {
      if (this.closed || signal?.aborted || !current()) throw new Error("Global memory identity expired");
      const cwd = join(this.root, scope);
      await mkdir(cwd, { recursive: true, mode: 0o700 });
      if (this.closed || signal?.aborted || !current()) throw new Error("Global memory identity expired");
      return new Promise<unknown>((resolve, reject) => {
        const env: NodeJS.ProcessEnv = {};
        for (const key of ["PATH", "SystemRoot", "WINDIR", "TMPDIR", "TMP", "TEMP"])
          if (process.env[key] !== undefined) env[key] = process.env[key];
        Object.assign(env, { HOME: cwd, USERPROFILE: cwd, PI_CONFIG_DIR: ".", PI_CODING_AGENT_DIR: cwd,
          BOSAGENT_GLOBAL_MEMORY_DB: join(cwd, "mnemopi.db") });
        const child = spawn(this.runtime.bunPath, ["--no-env-file", join(this.runtime.runtimeDirectory!, "scripts/omp-global-memory-worker.ts")],
          { cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
        this.active = child;
        child.stdout!.setEncoding("utf8");
        let output = "", failed = false;
        const stop = () => { failed = true; child.kill("SIGKILL"); };
        signal?.addEventListener("abort", stop, { once: true });
        if (signal?.aborted) stop();
        const timeout = setTimeout(stop, 8000);
        child.stdout!.on("data", data => { output += data.toString(); if (output.length > 4_000_000) stop(); });
        child.stderr!.on("data", () => undefined);
        child.stdin!.on("error", stop);
        child.once("error", () => { failed = true; });
        child.once("close", code => {
          clearTimeout(timeout);
          signal?.removeEventListener("abort", stop);
          if (this.active === child) this.active = undefined;
          try {
            if (failed || !current()) throw new Error();
            const result = JSON.parse(output);
            if (result.ok !== true || code !== 0) {
              const message = typeof result.error === "string" && /^memory\.(conflict|sensitive|projectUnavailable|limit|retired|readFailed)$/.test(result.error)
                ? result.error : "memory.readFailed";
              reject(new Error(message)); return;
            }
            resolve(result.result);
          } catch { reject(new Error("Global memory operation failed")); }
        });
        child.stdin!.end(JSON.stringify(command));
      });
    });
    this.queue = operation;
    return operation.finally(() => { this.pending--; });
  }
  cancel() { this.active?.kill("SIGKILL"); }
  async close() { this.closed = true; this.cancel(); await this.queue.catch(() => undefined); }
}
