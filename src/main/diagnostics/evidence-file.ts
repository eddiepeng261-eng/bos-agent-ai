import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fstatSync, mkdirSync, mkdtempSync, readSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EvidenceError } from '../../shared/diagnostics-evidence';
import type { EvidenceSdkLogCapture } from '../../shared/evidence-resources';

export interface EvidenceReadRuntime {
  readonly executable: string;
  readonly helperPath: string;
  readonly temporaryRoot?: string;
  readonly runtime: 'bun' | 'node';
}
export interface NativeEvidencePrefix {
  readonly data: Buffer;
  readonly size: number;
  readonly changed: boolean;
  readonly multiple: boolean;
  readonly missing: boolean;
}

/** Only fixed application-owned code runs; never inherit runtime injection variables. */
function runPinnedRead(root: string, request: Record<string, unknown>, runtime?: EvidenceReadRuntime): Record<string, unknown> {
  if (!runtime && process.versions.electron) throw new EvidenceError('invalid_input', 'Trusted evidence-read runtime is required in Electron');
  const selected: EvidenceReadRuntime = runtime ?? {
    executable: process.execPath,
    helperPath: fileURLToPath(new URL('../../../scripts/diagnostics-safe-read.mjs', import.meta.url)),
    runtime: ('Bun' in globalThis ? 'bun' : 'node') as 'bun' | 'node',
  };
  const privateRoot = mkdtempSync(join(selected.temporaryRoot ?? (process.platform === 'win32' ? tmpdir() : '/tmp'), 'bosagent-evidence-read-'));
  let child: SpawnSyncReturns<string>;
  try {
    const ownerNonce = randomBytes(32).toString('hex');
    writeFileSync(join(privateRoot, '.evidence-reader-owner'), ownerNonce, { mode: 0o600, flag: 'wx' });
    const home = join(privateRoot, 'home');
    const config = join(privateRoot, 'config');
    const cache = join(privateRoot, 'cache');
    const data = join(privateRoot, 'data');
    const state = join(privateRoot, 'state');
    const temp = join(privateRoot, 'tmp');
    for (const directory of [home, config, cache, data, state, temp]) mkdirSync(directory, { mode: 0o700 });
    child = spawnSync(selected.executable, [...(selected.runtime === 'bun' ? ['--no-env-file'] : []), selected.helperPath], {
      input: JSON.stringify({ ...request, root: resolve(root) }),
      encoding: 'utf8',
      maxBuffer: 176 * 1024 * 1024,
      timeout: 15_000,
      // Whitelist only; NODE_OPTIONS, BUN_OPTIONS, LD_*, and DYLD_* are never inherited.
      env: {
        PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C',
        HOME: home, XDG_CONFIG_HOME: config, XDG_CACHE_HOME: cache,
        XDG_DATA_HOME: data, XDG_STATE_HOME: state,
        TMPDIR: temp, TMP: temp, TEMP: temp,
        BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
        BUN_INSTALL_CACHE_DIR: cache,
        BOSAGENT_SAFE_READ_OWNER: ownerNonce,
      },
      cwd: privateRoot,
      windowsHide: true,
    });
  } finally { rmSync(privateRoot, { recursive: true, force: true }); }
  let response: Record<string, unknown>;
  try {
    const value: unknown = JSON.parse(child.stdout || '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid response');
    response = value as Record<string, unknown>;
  } catch { throw new EvidenceError('invalid_input', 'Secure evidence reader did not return a valid result'); }
  if (child.error || child.status !== 0 || response.error) {
    const code = String(response.error ?? child.error?.message ?? 'helper_failed');
    if (code === 'read_budget') throw new EvidenceError('unpack_budget_exceeded', 'Evidence physical input exceeds its read budget');
    if (['ELOOP', 'ENOTDIR', 'directory_changed'].includes(code)) throw new EvidenceError('symlink_not_allowed', 'Evidence directory is linked or changed during traversal');
    if (code === 'ENOENT') throw new EvidenceError('missing_entry', 'Evidence entry is missing');
    if (['source_changed', 'size_mismatch'].includes(code)) throw new EvidenceError('corrupt_zip', 'Evidence source changed or differs from manifest');
    throw new EvidenceError('invalid_input', `Secure evidence read failed: ${code}`);
  }
  return response;
}

/** A private fresh child pins cwd before reading; no process-wide cwd mutation in Main or workers. */
export class EvidenceDirectory {
  private constructor(private readonly root: string, private readonly runtime?: EvidenceReadRuntime) {}

  static open(path: string, runtime?: EvidenceReadRuntime): EvidenceDirectory {
    return new EvidenceDirectory(path, runtime);
  }

  desktopTail(path: string, limit: number): { data: Buffer; size: number; truncated: boolean; changed: boolean } {
    const value = runPinnedRead(this.root, { operation: 'desktop-tail', path, limit }, this.runtime);
    if (typeof value.data !== 'string' || typeof value.size !== 'number') throw new EvidenceError('corrupt_zip', 'Invalid desktop log sample');
    return { data: Buffer.from(value.data, 'base64'), size: value.size, truncated: value.truncated === true, changed: value.changed === true };
  }

  desktopWindow(path: string, limit: number, window: { from: number; to: number }) {
    const value = runPinnedRead(this.root, { operation: 'desktop-window', path, limit, ...window }, this.runtime);
    if (typeof value.data !== 'string' || typeof value.size !== 'number') throw new EvidenceError('corrupt_zip', 'Invalid desktop log window');
    return { data: Buffer.from(value.data, 'base64'), size: value.size, truncated: value.truncated === true, changed: value.changed === true,
      sourceSha256: value.sourceSha256, scannedBytes: value.scannedBytes, scanTruncated: value.scanTruncated === true,
      omittedRecords: value.omittedRecords, windowOmitted: value.windowOmitted === true };
  }

  read(path: string, limit: number, expectedSize?: number): Buffer {
    const result = runPinnedRead(this.root, { operation: 'read', path, limit, expectedSize }, this.runtime);
    if (typeof result.data !== 'string') throw new EvidenceError('corrupt_zip', 'Secure reader omitted evidence bytes');
    return Buffer.from(result.data, 'base64');
  }

  latestNative(limit: number): NativeEvidencePrefix {
    const result = runPinnedRead(this.root, { operation: 'latest', limit }, this.runtime);
    if (result.missing === true) return { data: Buffer.alloc(0), size: 0, changed: false, multiple: false, missing: true };
    if (typeof result.data !== 'string' || typeof result.size !== 'number') throw new EvidenceError('corrupt_zip', 'Secure reader omitted native bytes');
    return { data: Buffer.from(result.data, 'base64'), size: result.size, changed: result.changed === true, multiple: result.multiple === true, missing: false };
  }

  latestNativeTail(limit: number): NativeEvidencePrefix & { readonly header: Buffer; readonly truncated: boolean } {
    const result = runPinnedRead(this.root, { operation: 'latest-tail', limit }, this.runtime);
    if (result.missing === true) return { data: Buffer.alloc(0), header: Buffer.alloc(0), size: 0, changed: false, multiple: false, missing: true, truncated: false };
    if (typeof result.data !== 'string' || typeof result.header !== 'string' || typeof result.size !== 'number')
      throw new EvidenceError('corrupt_zip', 'Secure reader omitted native tail');
    return { data: Buffer.from(result.data, 'base64'), header: Buffer.from(result.header, 'base64'), size: result.size,
      changed: result.changed === true, multiple: result.multiple === true, missing: false, truncated: result.truncated === true };
  }

  sessionHistoryWindow(from: number, to: number, limit: number): NativeEvidencePrefix & { readonly truncated: boolean; readonly capacityTrimmed: boolean } {
    let result: Record<string, unknown>;
    try {
      result = runPinnedRead(this.root, { operation: 'session-window', from, to, limit }, this.runtime);
    } catch (error) {
      if (!(error instanceof EvidenceError) || error.code !== 'missing_entry') throw error;
      result = { missing: true };
    }
    if (result.missing === true) return { data: Buffer.alloc(0), size: 0, changed: false, multiple: false, missing: true, truncated: false, capacityTrimmed: false };
    if (typeof result.data !== 'string' || typeof result.size !== 'number') throw new EvidenceError('corrupt_zip', 'Secure reader omitted session window');
    return { data: Buffer.from(result.data, 'base64'), size: result.size, changed: result.changed === true,
      multiple: false, missing: false, truncated: result.truncated === true, capacityTrimmed: result.capacityTrimmed === true };
  }

  latestSessionHistory(limit: number): NativeEvidencePrefix {
    const result = runPinnedRead(this.root, { operation: 'latest-full', limit }, this.runtime);
    if (result.missing === true) return { data: Buffer.alloc(0), size: 0, changed: false, multiple: false, missing: true };
    if (typeof result.data !== 'string' || typeof result.size !== 'number') throw new EvidenceError('corrupt_zip', 'Secure reader omitted session history');
    return { data: Buffer.from(result.data, 'base64'), size: result.size, changed: result.changed === true, multiple: result.multiple === true, missing: false };
  }

  recentLogs(): { readonly files: readonly { readonly data: Buffer; readonly truncated: boolean; readonly changed: boolean }[]; readonly limited: boolean } {
    const result = runPinnedRead(this.root, { operation: 'logs' }, this.runtime);
    if (!Array.isArray(result.files) || result.files.length > 4) throw new EvidenceError('corrupt_zip', 'Secure reader omitted log sample');
    const files = result.files.map((file: unknown) => {
      if (!file || typeof file !== 'object' || !('data' in file) || typeof file.data !== 'string')
        throw new EvidenceError('corrupt_zip', 'Secure reader omitted log bytes');
      return { data: Buffer.from(file.data, 'base64'), truncated: 'truncated' in file && file.truncated === true,
        changed: 'changed' in file && file.changed === true };
    });
    return { files, limited: result.limited === true };
  }

  sdkLogTail(name: EvidenceSdkLogCapture['sourceName']) {
    const limit = 10 * 1024 * 1024;
    const result = runPinnedRead(this.root, { operation: 'sdk-log-tail', name, limit }, this.runtime);
    if (typeof result.data !== 'string' || typeof result.size !== 'number')
      throw new EvidenceError('corrupt_zip', 'Invalid SDK log sample');
    return { data: Buffer.from(result.data, 'base64'), size: result.size,
      truncated: result.truncated === true, changed: result.changed === true, nativeLogg: result.nativeLogg === true };
  }
}

/** Validate allocation bounds and read from the same descriptor, including growth detection. */
export function readEvidenceDescriptor(fd: number, limit: number, expectedSize?: number): Buffer {
  const before = fstatSync(fd);
  if (!before.isFile()) throw new EvidenceError('invalid_input', 'Evidence source must be a regular file');
  if (before.size > limit) throw new EvidenceError('unpack_budget_exceeded', 'Evidence physical input exceeds its read budget');
  if (expectedSize !== undefined && before.size !== expectedSize) throw new EvidenceError('corrupt_zip', 'Evidence file size differs from manifest');
  const data = Buffer.alloc(before.size);
  let offset = 0;
  while (offset < data.length) {
    const count = readSync(fd, data, offset, data.length - offset, offset);
    if (!count) throw new EvidenceError('corrupt_zip', 'Evidence source changed during read');
    offset += count;
  }
  const after = fstatSync(fd);
  if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) throw new EvidenceError('corrupt_zip', 'Evidence source changed during read');
  return data;
}
