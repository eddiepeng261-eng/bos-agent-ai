import { spawn } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { isAbsolute } from "node:path";
import { StringDecoder } from "node:string_decoder";

export class ScopedCommandInterruptedError extends Error {
  constructor(readonly reason: "cancelled" | "timed out") { super(`Scoped command ${reason}`); }
}

/** Caller must bind and consume the user's approval before invoking this worker. */
export async function runScopedCommand(options: {
  cwd: string; writePaths: string[]; ports: number[]; tempRoot: string;
  command: string; signal?: AbortSignal; timeoutMs?: number;
}): Promise<{ output: string; exitCode: number | null; signal: string | null }> {
  options.signal?.throwIfAborted();
  if (process.platform !== "darwin" || !isAbsolute(options.cwd) || !options.command)
    throw new Error("Invalid scoped command");
  const cwd = await realpath(options.cwd);
  const candidate = process.env.SSH_AUTH_SOCK;
  const authSocket = candidate && isAbsolute(candidate)
    ? await realpath(candidate).then(async path => (await stat(path)).isSocket() ? path : undefined).catch(() => undefined)
    : undefined;
  options.signal?.throwIfAborted();
  return await new Promise((resolve, reject) => {
    const env: NodeJS.ProcessEnv = { HOME: homedir(), PATH: process.env.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin",
      TMPDIR: process.env.TMPDIR ?? tmpdir(), ...(authSocket ? { SSH_AUTH_SOCK: authSocket } : {}) };
    for (const name of ["USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "LC_CTYPE", "TMP", "TEMP"])
      if (process.env[name]) env[name] = process.env[name];
    const child = spawn("/bin/sh", ["-c", options.command], { cwd, detached: true, stdio: ["ignore", "pipe", "pipe"], env });
    let output = "", interrupted: "cancelled" | "timed out" | undefined, truncated = false;
    let drainTimer: ReturnType<typeof setTimeout> | undefined;
    const stop = (reason: "cancelled" | "timed out") => {
      if (interrupted) return;
      interrupted = reason;
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        try { process.kill(-child.pid, "SIGKILL"); } catch { /* Group may have exited. */ }
        child.kill("SIGKILL");
      }
    };
    const cancel = () => stop("cancelled");
    const timer = setTimeout(() => stop("timed out"), options.timeoutMs ?? 1_800_000);
    options.signal?.addEventListener("abort", cancel, { once: true });
    const append = (text: string) => {
      const remaining = 1_000_000 - output.length;
      if (text.length > remaining) truncated = true;
      if (remaining > 0) output += text.slice(0, remaining);
    };
    const stdout = new StringDecoder("utf8"), stderr = new StringDecoder("utf8");
    child.stdout!.on("data", (chunk: Buffer) => append(stdout.write(chunk)));
    child.stderr!.on("data", (chunk: Buffer) => append(stderr.write(chunk)));
    // A detached background descendant may keep inherited pipes open after the shell exits.
    child.once("exit", () => { drainTimer = setTimeout(() => { child.stdout?.destroy(); child.stderr?.destroy(); }, 250); });
    child.once("error", error => { clearTimeout(timer); options.signal?.removeEventListener("abort", cancel); reject(error); });
    child.once("close", (exitCode, signal) => {
      clearTimeout(timer); if (drainTimer) clearTimeout(drainTimer);
      options.signal?.removeEventListener("abort", cancel);
      append(stdout.end()); append(stderr.end());
      if (interrupted) reject(new ScopedCommandInterruptedError(interrupted));
      else resolve({ output: truncated ? `${output}\n[Output truncated]` : output, exitCode, signal });
    });
    if (options.signal?.aborted) cancel();
  });
}
