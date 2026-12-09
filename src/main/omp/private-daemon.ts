import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { lstat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import type { EventEmitter } from "node:events";

const cleanups = new WeakMap<EventEmitter, Promise<void>>();
/** Owned by the existing manager, not a second process/session registry. */
export class PrivateDaemonLifetimes {
  private readonly active = new Set<Promise<void>>();
  track(child: EventEmitter, failure: (error: Error) => void): void {
    const cleanup = cleanups.get(child);
    if (!cleanup) return;
    this.active.add(cleanup);
    void cleanup.then(
      () => this.active.delete(cleanup),
      (error) => failure(error),
    );
  }
  async drain(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const results = await Promise.race([
        Promise.allSettled([...this.active]),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("OMP private daemon cleanup timed out")),
            25_000,
          );
        }),
      ]);
      if (results.some((result) => result.status === "rejected"))
        throw new Error(
          "OMP private daemon cleanup failed; private resources were retained",
        );
    } finally {
      clearTimeout(timer);
    }
  }
}

const DAEMON_DIR_NAME = /^\.bosagent-daemon-[0-9a-f-]{36}$/;

/** A path is an identity, not a request to start a daemon. Never reuse it, even
 * when the same session restarts; untrusted session env cannot redirect it. */
export function privateDaemonEnvironment(
  env: NodeJS.ProcessEnv,
  sessionDirectory: string,
  allocatedDirectory?: string,
): string {
  for (const key of Object.keys(env))
    if (key.toUpperCase().startsWith("OMP_DAEMON_")) delete env[key];
  const directory =
    allocatedDirectory &&
    isAbsolute(allocatedDirectory) &&
    dirname(allocatedDirectory) === sessionDirectory &&
    DAEMON_DIR_NAME.test(basename(allocatedDirectory))
      ? allocatedDirectory
      : join(sessionDirectory, `.bosagent-daemon-${randomUUID()}`);
  env.OMP_DAEMON_DIR = directory;
  return directory;
}

/** Allocate a fresh private daemon identity and resolve its IPC socket path
 * without creating the directory or spawning a daemon. */
export async function preparePrivateDaemonForSandbox(
  bunPath: string,
  sessionDirectory: string,
): Promise<{ directory: string; endpoint?: string }> {
  const directory = join(sessionDirectory, `.bosagent-daemon-${randomUUID()}`);
  const helper = join(
    dirname(bunPath),
    "..",
    "scripts",
    "omp-daemon-cleanup.ts",
  );
  const helperInfo = await lstat(helper).catch(() => undefined);
  if (!helperInfo?.isFile() || helperInfo.isSymbolicLink())
    return { directory };
  const endpoint = await new Promise<string | undefined>((resolve) => {
    const child = spawn(bunPath, ["--no-env-file", helper, "--endpoint", directory], {
      cwd: dirname(bunPath),
      env: {
        ...(process.env.PATH !== undefined ? { PATH: process.env.PATH } : {}),
        ...(process.env.HOME !== undefined ? { HOME: process.env.HOME } : {}),
        ...(process.env.TMPDIR !== undefined ? { TMPDIR: process.env.TMPDIR } : {}),
      },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let output = "";
    let failed = false;
    const timer = setTimeout(() => {
      failed = true;
      child.kill("SIGKILL");
    }, 5_000);
    child.stdout?.on("data", (chunk) => {
      output += String(chunk);
      if (output.length > 4096) {
        failed = true;
        child.kill("SIGKILL");
      }
    });
    child.stderr?.resume();
    child.once("error", () => {
      failed = true;
      clearTimeout(timer);
      resolve(undefined);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (failed || code !== 0) {
        resolve(undefined);
        return;
      }
      try {
        const parsed = JSON.parse(output) as { ok?: unknown; endpoint?: unknown };
        const value = parsed.ok === true && typeof parsed.endpoint === "string"
          ? parsed.endpoint
          : undefined;
        resolve(
          value && isAbsolute(value) && value.endsWith(".sock") && !value.includes("\0") && !value.includes("\n")
            ? value
            : undefined,
        );
      } catch {
        resolve(undefined);
      }
    });
  });
  return endpoint ? { directory, endpoint } : { directory };
}

export function ownPrivateDaemon(
  child: EventEmitter,
  bunPath: string,
  directory: string,
  env: NodeJS.ProcessEnv,
): void {
  let resolve!: () => void, reject!: (error: Error) => void;
  const cleanup = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  cleanups.set(child, cleanup);
  // The existing manager tracks and reports the same promise, including after
  // an unexpected exit removed its session slot.
  void cleanup.catch(() => undefined);
  let started = false;
  const finish = () => {
    if (started) return;
    started = true;
    void cleanupPrivateDaemon(bunPath, directory, env).then(resolve, reject);
  };
  child.once("exit", finish);
  // A failed spawn has no exit event; close is also guaranteed after error.
  child.once("close", finish);
}

export async function waitPrivateDaemon(child: EventEmitter): Promise<void> {
  await cleanups.get(child);
}

async function cleanupPrivateDaemon(
  bunPath: string,
  directory: string,
  original: NodeJS.ProcessEnv,
): Promise<void> {
  const entry = await lstat(directory).catch((error) => {
    if (error.code === "ENOENT") return undefined;
    throw new Error("OMP private daemon directory could not be checked");
  });
  if (!entry) return;
  if (!entry.isDirectory() || entry.isSymbolicLink())
    throw new Error("OMP private daemon directory identity changed");
  const env: NodeJS.ProcessEnv = { OMP_DAEMON_DIR: directory };
  for (const key of [
    "PATH",
    "SystemRoot",
    "WINDIR",
    "HOME",
    "USERPROFILE",
    "TMPDIR",
    "TMP",
    "TEMP",
    "PI_CODING_AGENT_DIR",
    "NODE_ENV",
    "BUN_ENV",
  ])
    if (original[key] !== undefined) env[key] = original[key];
  const helper = join(
    dirname(bunPath),
    "..",
    "scripts",
    "omp-daemon-cleanup.ts",
  );
  await new Promise<void>((resolve, reject) => {
    const cleanup = spawn(bunPath, ["--no-env-file", helper, directory], {
      cwd: dirname(directory),
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let output = "";
    let failure = false;
    const timer = setTimeout(() => {
      failure = true;
      cleanup.kill("SIGKILL");
    }, 20_000);
    cleanup.stdout?.on("data", (chunk) => {
      output += String(chunk);
      if (output.length > 4096) {
        failure = true;
        cleanup.kill("SIGKILL");
      }
    });
    // Native messages may contain private paths or payloads; never surface them.
    cleanup.stderr?.resume();
    cleanup.once("error", () => {
      failure = true;
    });
    cleanup.once("close", (code) => {
      clearTimeout(timer);
      let ok = false;
      try {
        ok = JSON.parse(output).ok === true;
      } catch {
        /* Invalid is failure. */
      }
      if (!failure && code === 0 && ok) resolve();
      else
        reject(
          new Error(
            "OMP private daemon cleanup failed; private resources were retained",
          ),
        );
    });
  });
}
