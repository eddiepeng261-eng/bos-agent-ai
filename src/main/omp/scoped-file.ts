import { spawn } from "node:child_process";
import { realpath } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";
import type { Writable } from "node:stream";
import { MACOS_SANDBOX_EXEC } from "./macos-seatbelt";

/** Caller owns exact-file approval and must validate the destination identity. */
export async function writeScopedFile(options: { path: string; content: string; signal?: AbortSignal }): Promise<void> {
  options.signal?.throwIfAborted();
  if (process.platform !== "darwin" || !isAbsolute(options.path) ||
      options.path.includes("\n") || options.path.includes("\0") || Buffer.byteLength(options.content) > 4_000_000)
    throw new Error("Scoped file write unavailable");
  if (await realpath(dirname(options.path)) !== dirname(options.path)) throw new Error("Scoped file parent changed");
  const profile = `(version 1)
(deny default)
(import "system.sb")
(deny process-fork)
(allow process-exec*)
(allow process-info* (target self))
(allow signal (target self))
(allow sysctl-read)
(allow file-read* file-map-executable)
(allow file-write* (literal ${JSON.stringify(options.path)}))
`;
  options.signal?.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const child = spawn(MACOS_SANDBOX_EXEC, ["-f", "/dev/fd/3", "/usr/bin/tee", options.path], {
      detached: true, stdio: ["pipe", "ignore", "ignore", "pipe"], env: { PATH: "/usr/bin:/bin" },
    });
    let cancelled = false;
    const stop = () => { cancelled = true; child.kill("SIGKILL"); };
    const timer = setTimeout(stop, 30_000);
    options.signal?.addEventListener("abort", stop, { once: true });
    child.stdin!.on("error", () => {});
    const profilePipe = child.stdio[3] as Writable;
    profilePipe.on("error", () => {}); profilePipe.end(profile);
    child.once("error", error => { clearTimeout(timer); options.signal?.removeEventListener("abort", stop); reject(error); });
    child.once("close", code => {
      clearTimeout(timer); options.signal?.removeEventListener("abort", stop);
      if (cancelled || code !== 0) reject(new Error("Scoped file write failed or was cancelled")); else resolve();
    });
    if (options.signal?.aborted) stop();
    else child.stdin!.end(options.content, "utf8");
  });
}
