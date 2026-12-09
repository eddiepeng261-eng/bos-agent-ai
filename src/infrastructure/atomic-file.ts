import {
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";

/**
 * Windows NTFS `MoveFileExW` (used by libuv `uv_fs_rename`) cannot replace a
 * target file or move a freshly written `.tmp` file while another handle is
 * open on either path (concurrent in-process `readFile`, Windows Defender / AV
 * real-time scanners, Search Indexer, etc.), returning `EPERM` / `EBUSY` /
 * `EACCES` transiently.
 */
const WIN32_TRANSIENT_FS_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const DEFAULT_ASYNC_RENAME_DELAYS_MS = [10, 20, 40, 80, 120, 200, 250, 300, 400, 500] as const;
const DEFAULT_SYNC_RENAME_DELAYS_MS = [5, 10, 20, 40, 80, 100] as const;
const DEFAULT_ASYNC_READ_DELAYS_MS = [10, 20, 40, 80, 120, 200] as const;
const DEFAULT_SYNC_READ_DELAYS_MS = [5, 10, 20, 40, 80] as const;

const syncSleepCell = new Int32Array(new SharedArrayBuffer(4));
const activeCommits = new Map<string, Promise<void>>();

export interface RenameRetryOptions {
  platform?: NodeJS.Platform;
  delaysMs?: readonly number[];
  renameFn?: (source: string, target: string) => Promise<void>;
  sleepFn?: (ms: number) => Promise<void>;
}

export interface RenameSyncRetryOptions {
  platform?: NodeJS.Platform;
  delaysMs?: readonly number[];
  renameSyncFn?: (source: string, target: string) => void;
  sleepSyncFn?: (ms: number) => void;
}

export interface WriteAtomicAsyncOptions extends RenameRetryOptions {
  mode?: number;
  dirMode?: number;
  encoding?: BufferEncoding;
  flush?: boolean;
}

export interface ReadOptionalAsyncOptions {
  platform?: NodeJS.Platform;
  delaysMs?: readonly number[];
  readFileFn?: (path: string, encoding: BufferEncoding) => Promise<string>;
  sleepFn?: (ms: number) => Promise<void>;
}

export interface ReadOptionalSyncOptions {
  platform?: NodeJS.Platform;
  delaysMs?: readonly number[];
  readFileSyncFn?: (path: string, encoding: BufferEncoding) => string;
  sleepSyncFn?: (ms: number) => void;
}

function isWindowsTransientFsError(
  error: unknown,
  platform: NodeJS.Platform,
): boolean {
  if (platform !== "win32") return false;
  const code = (error as NodeJS.ErrnoException | null | undefined)?.code;
  return typeof code === "string" && WIN32_TRANSIENT_FS_CODES.has(code);
}

function commitKey(path: string, platform: NodeJS.Platform): string {
  const absolute = resolve(path);
  return platform === "win32" ? absolute.toLowerCase() : absolute;
}

function sleepAsync(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

function sleepSync(ms: number): void {
  if (ms > 0) Atomics.wait(syncSleepCell, 0, 0, ms);
}

export async function renameReplacingFile(
  source: string,
  target: string,
  options?: RenameRetryOptions,
): Promise<void> {
  const platform = options?.platform ?? process.platform;
  const delays = options?.delaysMs ?? DEFAULT_ASYNC_RENAME_DELAYS_MS;
  const doRename = options?.renameFn ?? rename;
  const doSleep = options?.sleepFn ?? sleepAsync;
  const key = commitKey(target, platform);
  const previous = activeCommits.get(key);
  let release!: () => void;
  const current = new Promise<void>((done) => {
    release = done;
  });
  const chain = previous ? previous.then(() => current) : current;
  activeCommits.set(key, chain);
  try {
    if (previous) await previous;
    let attempt = 0;
    while (true) {
      try {
        await doRename(source, target);
        return;
      } catch (error) {
        if (!isWindowsTransientFsError(error, platform) || attempt >= delays.length) {
          throw error;
        }
        await doSleep(delays[attempt]!);
        attempt++;
      }
    }
  } finally {
    release();
    if (activeCommits.get(key) === chain) activeCommits.delete(key);
  }
}

export function renameReplacingFileSync(
  source: string,
  target: string,
  options?: RenameSyncRetryOptions,
): void {
  const platform = options?.platform ?? process.platform;
  const delays = options?.delaysMs ?? DEFAULT_SYNC_RENAME_DELAYS_MS;
  const doRename = options?.renameSyncFn ?? renameSync;
  const doSleep = options?.sleepSyncFn ?? sleepSync;
  let attempt = 0;
  while (true) {
    try {
      doRename(source, target);
      return;
    } catch (error) {
      if (!isWindowsTransientFsError(error, platform) || attempt >= delays.length) {
        throw error;
      }
      doSleep(delays[attempt]!);
      attempt++;
    }
  }
}

export function readOptionalText(
  path: string,
  options?: ReadOptionalSyncOptions,
): string | undefined {
  const platform = options?.platform ?? process.platform;
  const delays = options?.delaysMs ?? DEFAULT_SYNC_READ_DELAYS_MS;
  const doRead = options?.readFileSyncFn ?? ((file, encoding) => readFileSync(file, encoding));
  const doSleep = options?.sleepSyncFn ?? sleepSync;
  let attempt = 0;
  while (true) {
    try {
      return doRead(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      if (!isWindowsTransientFsError(error, platform) || attempt >= delays.length) {
        throw error;
      }
      doSleep(delays[attempt]!);
      attempt++;
    }
  }
}

export async function readOptionalTextAsync(
  path: string,
  options?: ReadOptionalAsyncOptions,
): Promise<string | undefined> {
  const platform = options?.platform ?? process.platform;
  const delays = options?.delaysMs ?? DEFAULT_ASYNC_READ_DELAYS_MS;
  const doRead = options?.readFileFn ?? ((file, encoding) => readFile(file, encoding));
  const doSleep = options?.sleepFn ?? sleepAsync;
  const key = commitKey(path, platform);
  while (activeCommits.has(key)) {
    await activeCommits.get(key);
  }
  let attempt = 0;
  while (true) {
    try {
      return await doRead(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      if (!isWindowsTransientFsError(error, platform) || attempt >= delays.length) {
        throw error;
      }
      await doSleep(delays[attempt]!);
      while (activeCommits.has(key)) {
        await activeCommits.get(key);
      }
      attempt++;
    }
  }
}

/** Replace a single file only after a complete private temporary file is written. */
export function writeAtomicFile(
  path: string,
  contents: string | Uint8Array,
): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  let renamed = false;
  try {
    writeFileSync(temporary, contents, { mode: 0o600, flag: "wx" });
    renameReplacingFileSync(temporary, path);
    renamed = true;
  } finally {
    if (!renamed) {
      try {
        unlinkSync(temporary);
      } catch {
        // Best-effort temp cleanup must never mask the primary write/rename error.
      }
    }
  }
}

/** Async equivalent of writeAtomicFile with Windows transient rename retry. */
export async function writeAtomicFileAsync(
  path: string,
  contents: string | Uint8Array,
  options?: WriteAtomicAsyncOptions,
): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: options?.dirMode ?? 0o700 });
  const temporary = `${path}.${randomUUID()}.tmp`;
  let renamed = false;
  try {
    await writeFile(temporary, contents, {
      mode: options?.mode ?? 0o600,
      flag: "wx",
      ...(options?.encoding ? { encoding: options.encoding } : {}),
      ...(options?.flush ? { flush: true } : {}),
    });
    await renameReplacingFile(temporary, path, options);
    renamed = true;
  } finally {
    if (!renamed) {
      await rm(temporary, { force: true }).catch(() => undefined);
    }
  }
}
