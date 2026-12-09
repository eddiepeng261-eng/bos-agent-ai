import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { CuaDriverClientOptions } from "./cua-driver";

type Run = NonNullable<CuaDriverClientOptions["run"]>;
export type StaleDaemonStop = { socket: string; pid: number };

const ROOT_PATTERN = /^bosagent-cua-(\d+)$/;

/** A stopped process answers ESRCH; anything else (EPERM) is still alive. */
function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
}

/** True when a process with this id is gone, as opposed to alive or unknown. */
function parentGone(pid: number, probe: (pid: number) => boolean): boolean {
  try { return !probe(pid); } catch { return false; }
}

/**
 * The socket and pid file live in a directory named after the BosAgent pid that
 * started the daemon. When that process dies without a clean shutdown, the
 * daemon keeps running and keeps a full-screen agent-cursor overlay window on
 * the desktop; a later run then stacks its own overlay beside it.
 *
 * Only siblings whose recorded parent pid is provably gone are returned, so a
 * second live BosAgent instance keeps its daemon. The stop itself is scoped by
 * `--expected-pid`, so a recycled pid cannot kill an unrelated process, and the
 * user's default daemon (never in this directory scheme) is never a candidate.
 */
export function staleDaemonRoots(
  ownRoot: string,
  probe: (pid: number) => boolean = processAlive,
): string[] {
  const own = basename(ownRoot);
  const ownPid = ROOT_PATTERN.exec(own)?.[1];
  if (!ownPid) return [];
  let names: string[];
  try { names = readdirSync(dirname(ownRoot)); } catch { return []; }
  return names.flatMap((name) => {
    const match = ROOT_PATTERN.exec(name);
    if (!match || name === own) return [];
    if (!parentGone(Number(match[1]), probe)) return [];
    const root = join(dirname(ownRoot), name);
    return hasDaemonFiles(root) ? [root] : [];
  });
}

/**
 * A real daemon directory holds both the recorded pid and its socket. Test
 * fixtures and aborted starts leave directories with neither or only one, and
 * they must never be handed to `stop`.
 */
export function hasDaemonFiles(root: string): boolean {
  return staleDaemonPid(root) !== null && existsSync(join(root, "driver.sock"));
}

export function staleDaemonPid(root: string): number | null {
  try {
    const value = Number.parseInt(readFileSync(join(root, "driver.pid"), "utf8").trim(), 10);
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

function socketFor(root: string): string {
  return process.platform === "win32" ? `\\\\.\\pipe\\${basename(root)}` : join(root, "driver.sock");
}

/**
 * Best effort by design: an unconfirmed stop must not keep this run from
 * starting, and the caller keeps its own authoritative daemon identity. The
 * answer is used for diagnostics only.
 */
export async function stopStaleDaemons(
  bin: string,
  roots: readonly string[],
  run: Run,
): Promise<StaleDaemonStop[]> {
  const stopped: StaleDaemonStop[] = [];
  for (const root of roots) {
    const pid = staleDaemonPid(root);
    if (!pid) continue;
    const socket = socketFor(root);
    try {
      const result = await run(bin, ["stop", "--socket", socket, "--expected-pid", String(pid)], null, 5_000);
      if (result.code === 0) stopped.push({ socket, pid });
    } catch { /* A daemon that is already gone needs no cleanup. */ }
  }
  return stopped;
}
