import { constants, closeSync, fstatSync, openSync, readSync, mkdirSync, writeFileSync, lstatSync, fsyncSync } from 'node:fs';
import { mkdir, open, readdir, lstat, rm } from 'node:fs/promises';
import { dirname, join, resolve, parse, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { renameReplacingFile, renameReplacingFileSync } from '../../infrastructure/atomic-file.js';

export const MiB = 1024 * 1024;
export const safeId = (id: string): boolean => /^[a-zA-Z0-9_-]{1,64}$/.test(id);
/** Application-owned trees still reject symlinks, including parent components. */
export function assertDirectory(path: string): void {
  const absolute = resolve(path), root = parse(absolute).root;
  let current = root;
  for (const part of absolute.slice(root.length).split(sep).filter(Boolean)) {
    current = join(current, part);
    const info = lstatSync(current);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('unsafe_directory');
  }
}
export function readJson<T>(path: string): T {
  assertDirectory(dirname(path));
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > 16 * 1024) throw new Error('invalid_metadata');
    const data = Buffer.alloc(info.size);
    if (readSync(fd, data, 0, data.length, 0) !== data.length) throw new Error('metadata_changed');
    return JSON.parse(data.toString('utf8')) as T;
  } finally { closeSync(fd); }
}
export function writeJson(path: string, data: unknown): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  assertDirectory(dirname(path));
  const text = JSON.stringify(data, null, 2);
  if (Buffer.byteLength(text) > 16 * 1024) throw new Error('metadata_capacity');
  const temp = `${path}.tmp`;
  const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o600);
  try { writeFileSync(fd, text); fsyncSync(fd); } finally { closeSync(fd); }
  renameReplacingFileSync(temp, path);
  // Windows cannot open directories for fsync; file contents were synced above.
  if (process.platform !== 'win32') {
    const directory = openSync(dirname(path), constants.O_RDONLY | constants.O_NOFOLLOW);
    try { fsyncSync(directory); } finally { closeSync(directory); }
  }
}
export async function names(path: string): Promise<string[]> {
  try { assertDirectory(path); return (await readdir(path)).sort(); } catch { return []; }
}
export async function diskBytes(path: string, budget = { entries: 8192 }, depth = 0): Promise<number> {
  if (depth > 16) throw new Error('directory_budget');
  let size = 0;
  for (const name of await names(path)) {
    if (--budget.entries < 0) throw new Error('directory_budget');
    const file = join(path, name), info = await lstat(file);
    if (info.isSymbolicLink()) throw new Error('unsafe_file');
    size += info.isDirectory() ? await diskBytes(file, budget, depth + 1) : Math.max(info.size, info.blocks * 512);
  }
  return size;
}
export interface CapturedFile { path: string; sourceBytes: number; bytes: number; sha256: string; truncated: boolean; changed: boolean }
/** Tail only, bounded before allocation; sources are never moved or truncated. */
export async function captureFile(source: string, target: string, path: string, limit: number): Promise<CapturedFile> {
  assertDirectory(dirname(source));
  const input = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await input.stat();
    if (!before.isFile()) throw new Error('unsafe_file');
    const length = Math.min(before.size, limit), data = Buffer.alloc(length);
    const { bytesRead } = await input.read(data, 0, length, Math.max(0, before.size - length));
    const bytes = data.subarray(0, bytesRead);
    const after = await input.stat();
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    assertDirectory(dirname(target));
    const temporary = `${target}.tmp`;
    const output = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o600);
    try { await output.writeFile(bytes); await output.sync(); } finally { await output.close(); }
    await renameReplacingFile(temporary, target);
    if (process.platform !== 'win32') {
      const parent = await open(dirname(target), constants.O_RDONLY | constants.O_NOFOLLOW);
      try { await parent.sync(); } finally { await parent.close(); }
    }
    return { path, sourceBytes: before.size, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
      truncated: before.size > bytes.length, changed: before.size !== after.size || before.mtimeMs !== after.mtimeMs };
  } finally { await input.close(); }
}
export async function removeTree(path: string): Promise<void> { assertDirectory(dirname(path)); await rm(path, { recursive: true, force: true }); }
