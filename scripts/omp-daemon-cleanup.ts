// Invoked only after the owning RPC process exited, by application-managed Bun.
import { basename, dirname, isAbsolute, join } from "node:path";
import { lstat, readFile, realpath, rm } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Database } from "bun:sqlite";
import { logger } from "@oh-my-pi/pi-utils";
import type { DaemonClient } from "@oh-my-pi/pi-coding-agent/daemon/protocol";

logger.setTransports({ file: false, console: false });
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
};

function isValidPrivateDaemonDirectory(directory: string): boolean {
  return (
    isAbsolute(directory) &&
    /^\.bosagent-daemon-[0-9a-f-]{36}$/.test(basename(directory))
  );
}

export async function resolveOwnedDaemonEndpoint(
  directory: string,
): Promise<string> {
  if (!isValidPrivateDaemonDirectory(directory))
    throw new Error("Invalid private daemon identity");
  const runtime = dirname(dirname(fileURLToPath(import.meta.url)));
  const { ipcEndpoint } = (await import(
    pathToFileURL(
      join(runtime, "node_modules/@oh-my-pi/pi-natives/native/index.js"),
    ).href
  )) as { ipcEndpoint(dir: string, name: string): string };
  return ipcEndpoint(directory, "daemon");
}

async function hasLiveHandover(directory: string): Promise<boolean> {
  try {
    const raw = await readFile(join(directory, "handover.json"), "utf8");
    const parsed = JSON.parse(raw) as { pid?: unknown };
    return (
      typeof parsed?.pid === "number" &&
      Number.isSafeInteger(parsed.pid) &&
      parsed.pid > 1 &&
      alive(parsed.pid)
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    return true;
  }
}

async function hasLiveStoredUnits(directory: string): Promise<boolean> {
  const dbPath = join(directory, "daemon.db");
  const info = await lstat(dbPath).catch((error) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  });
  if (!info) return false;
  if (!info.isFile() || info.isSymbolicLink()) return true;
  let db: Database | undefined;
  try {
    db = new Database(dbPath, { readonly: true });
    const table = db
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='units'",
      )
      .get();
    if (!table) return false;
    const rows = db
      .query<{ pid: number | null; snapshot: string }, []>(
        "SELECT pid, snapshot FROM units",
      )
      .all();
    for (const row of rows) {
      if (
        typeof row.pid === "number" &&
        Number.isSafeInteger(row.pid) &&
        row.pid > 1 &&
        alive(row.pid)
      )
        return true;
      try {
        const snapshot = JSON.parse(row.snapshot) as { state?: unknown };
        if (
          typeof snapshot?.state === "string" &&
          !["exited", "failed"].includes(snapshot.state)
        )
          return true;
      } catch {
        return true;
      }
    }
    return false;
  } catch {
    return true;
  } finally {
    db?.close();
  }
}

async function canRemoveDeadDaemonDirectory(
  runtime: string,
  directory: string,
): Promise<boolean> {
  const { FileLock } = (await import(
    pathToFileURL(
      join(runtime, "node_modules/@oh-my-pi/pi-natives/native/index.js"),
    ).href
  )) as {
    FileLock: { tryAcquire(path: string): { acquired: boolean; release(): void } };
  };
  const lockPath = join(directory, "daemon.lock");
  const lockInfo = await lstat(lockPath).catch((error) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  });
  if (lockInfo?.isSymbolicLink()) return false;
  const lock = lockInfo ? FileLock.tryAcquire(lockPath) : undefined;
  if (lock && !lock.acquired) return false;
  try {
    if (await hasLiveHandover(directory)) return false;
    if (await hasLiveStoredUnits(directory)) return false;
    return true;
  } finally {
    lock?.release();
  }
}

export async function cleanupOwnedDaemon(directory: string): Promise<void> {
  if (
    !isAbsolute(directory) ||
    !/^\.bosagent-daemon-[0-9a-f-]{36}$/.test(basename(directory)) ||
    process.env.OMP_DAEMON_DIR !== directory ||
    Object.keys(process.env).some(
      (key) =>
        key.toUpperCase().startsWith("OMP_DAEMON_") && key !== "OMP_DAEMON_DIR",
    )
  )
    throw new Error("Invalid private daemon identity");
  const before = await lstat(directory).catch((error) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (!before) return; // No imports, token lookup, mkdir or spawn on the absent path.
  if (!before.isDirectory() || before.isSymbolicLink())
    throw new Error("Private daemon identity changed");
  const canonical = await realpath(directory);
  const entries = await Promise.all(
    ["token", "daemon.lock"].map((name) =>
      lstat(join(directory, name)).catch((error) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      }),
    ),
  );
  // A local MCP store uses modules/ without ever starting a daemon. Do not
  // create a token or treat that ordinary no-daemon state as failed shutdown.
  if (entries.every((entry) => entry === undefined)) return;
  if (entries.some((entry) => entry?.isSymbolicLink()))
    throw new Error("Invalid daemon metadata");
  const runtime = dirname(dirname(fileURLToPath(import.meta.url)));
  const { probeDaemon } = (await import(
    pathToFileURL(
      join(
        runtime,
        "node_modules/@oh-my-pi/pi-coding-agent/src/daemon/client.ts",
      ),
    ).href
  )) as { probeDaemon(): Promise<DaemonClient | undefined> };
  const client = await probeDaemon();
  if (!client) {
    if (!(await canRemoveDeadDaemonDirectory(runtime, directory)))
      throw new Error("Private daemon did not answer; retained for recovery");
    const after = await lstat(directory);
    if (
      after.isSymbolicLink() ||
      after.ino !== before.ino ||
      after.dev !== before.dev ||
      (await realpath(directory)) !== canonical
    )
      throw new Error("Private daemon directory identity changed");
    await rm(directory, { recursive: true });
    return;
  }
  const identity = client.welcome.daemon;
  const signal = AbortSignal.timeout(12_000);
  try {
    if (
      !Number.isSafeInteger(identity.pid) ||
      identity.pid <= 1 ||
      identity.pid === process.pid ||
      !identity.build ||
      !Number.isFinite(identity.startedAt)
    )
      throw new Error("Invalid daemon welcome");
    const ping = await client.request({ op: "ping" }, signal);
    if (ping.pid !== identity.pid || ping.build !== identity.build)
      throw new Error("Daemon identity changed");
    const { units } = await client.request({ op: "list" }, signal);
    // shutdown alone deliberately leaves detached units alive in 19.3.
    for (const unit of units) {
      if (["exited", "failed"].includes(unit.state)) continue;
      if (
        !["starting", "running", "ready", "restarting", "stopping"].includes(
          unit.state,
        )
      )
        throw new Error("Unknown daemon unit state");
      const stopped = await client.request(
        {
          op: "stop",
          unit: unit.id,
          generation: unit.generation,
          timeoutMs: 2000,
        },
        signal,
      );
      if (!["exited", "failed"].includes(stopped.unit.state))
        throw new Error("Private daemon unit did not stop");
    }
    const remaining = await client.request({ op: "list" }, signal);
    if (
      remaining.units.some((unit) => !["exited", "failed"].includes(unit.state))
    )
      throw new Error("Private daemon still owns active units");
    await client.request({ op: "shutdown" }, signal);
  } finally {
    client.close();
  }
  const deadline = Date.now() + 5000;
  while (alive(identity.pid) && Date.now() < deadline) await Bun.sleep(25);
  if (alive(identity.pid))
    throw new Error("Private daemon exit was not confirmed");
  const after = await lstat(directory);
  if (
    after.isSymbolicLink() ||
    after.ino !== before.ino ||
    after.dev !== before.dev ||
    (await realpath(directory)) !== canonical
  )
    throw new Error("Private daemon directory identity changed");
  await rm(directory, { recursive: true });
}

if (import.meta.main) {
  try {
    if (process.argv[2] === "--endpoint") {
      const endpoint = await resolveOwnedDaemonEndpoint(process.argv[3] ?? "");
      process.stdout.write(JSON.stringify({ ok: true, endpoint }) + "\n");
    } else {
      await cleanupOwnedDaemon(process.argv[2] ?? "");
      process.stdout.write(JSON.stringify({ ok: true }) + "\n");
    }
  } catch {
    process.stdout.write(JSON.stringify({ ok: false }) + "\n");
    process.exitCode = 1;
  }
}
