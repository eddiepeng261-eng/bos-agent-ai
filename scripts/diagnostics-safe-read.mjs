import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, rmSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { openSafeDirectory, sameFileIdentity } from './diagnostics-pin-directory.mjs';

// This fixed helper accepts no commands and executes no evidence content. Its cwd is private.
const MAX_FILE = 130 * 1024 * 1024;
const MAX_REQUEST = 64 * 1024;
const VALID_OPERATIONS = ['names', 'read', 'latest', 'latest-tail', 'latest-full', 'session-window', 'logs', 'sdk-log-tail', 'desktop-tail', 'desktop-window'];
/** Scan the pinned snapshot before applying the output budget. Never execute log text. */
function writeDesktopWindow(fd, before, request, validate) {
  if (!Number.isSafeInteger(request.from) || !Number.isSafeInteger(request.to) || request.from < 0 || request.from > request.to) throw new Error('invalid_request');
  const limit = request.limit, block = Buffer.alloc(64 * 1024), records = [];
  const start = Math.max(0, before.size - 128 * 1024 * 1024);
  let position = start, carry = [], carryBytes = 0, discarding = start > 0;
  let include = false, windowOmitted = false, omittedRecords = 0, bytes = 0, head = 0;
  const hash = start === 0 ? createHash('sha256') : undefined;
  const accept = line => {
    const text = line.toString('utf8');
    if (!text) return;
    let raw;
    try { const value = JSON.parse(text); raw = value?.observedAt ?? value?.at ?? value?.timestamp ?? value?.time; }
    catch { raw = /^\[?(\d{4}-\d{2}-\d{2}[T ][\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)/.exec(text)?.[1]; }
    if (raw !== undefined) {
      const at = typeof raw === 'number' ? raw : Date.parse(String(raw));
      include = Number.isFinite(at) && at >= request.from && at <= request.to;
    }
    if (!include) { windowOmitted = true; return; }
    const data = Buffer.concat([line, Buffer.from('\n')]);
    if (data.length > limit) { omittedRecords++; return; }
    records.push(data); bytes += data.length;
    while (bytes > limit) { bytes -= records[head].length; records[head++] = null; omittedRecords++; }
    if (head > 1024) { records.splice(0, head); head = 0; }
  };
  while (position < before.size) {
    const count = readSync(fd, block, 0, Math.min(block.length, before.size - position), position);
    if (!count) throw new Error('source_changed');
    hash?.update(block.subarray(0, count)); position += count;
    let offset = 0;
    for (let index = 0; index < count; index++) if (block[index] === 10) {
      if (!discarding) {
        if (carryBytes + index - offset <= 64 * 1024) accept(Buffer.concat([...carry, block.subarray(offset, index)]));
        else { omittedRecords++; include = false; }
      }
      carry = []; carryBytes = 0; discarding = false; offset = index + 1;
    }
    if (!discarding) {
      carry.push(Buffer.from(block.subarray(offset, count))); carryBytes += count - offset;
      if (carryBytes > 64 * 1024) { carry = []; carryBytes = 0; discarding = true; omittedRecords++; include = false; }
    }
  }
  // An unfinished line may still be being written; never export it as a complete record.
  if (carryBytes) omittedRecords++;
  const after = fstatSync(fd);
  validate();
  process.stdout.write(JSON.stringify({ data: Buffer.concat(records.slice(head)).toString('base64'), size: before.size,
    scannedBytes: before.size - start, sourceSha256: hash?.digest('hex'), scanTruncated: start > 0,
    truncated: start > 0 || omittedRecords > 0, omittedRecords, windowOmitted,
    changed: before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs }));
}

function readSdkTail(fd, limit) {
  const before = fstatSync(fd);
  const length = Math.min(before.size, limit);
  const data = Buffer.alloc(length);
  const start = before.size - length;
  let offset = 0;
  while (offset < length) {
    const count = readSync(fd, data, offset, length - offset, start + offset);
    if (!count) throw new Error('source_changed');
    offset += count;
  }
  const header = start > 0 ? Buffer.alloc(4) : data;
  if (start > 0 && readSync(fd, header, 0, header.length, 0) !== header.length) throw new Error('source_changed');
  const after = fstatSync(fd);
  return { data: data.toString('base64'), size: before.size, truncated: start > 0, nativeLogg: header.toString('ascii', 0, 4) === 'LOGG',
    changed: before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs };
}

async function main() {
let ownedStartupRoot;
let startupIdentity;
try {
  const startupRoot = realpathSync(process.cwd());
  const nonce = process.env.BOSAGENT_SAFE_READ_OWNER;
  if (process.platform !== 'win32' && constants.O_NOFOLLOW && /^bosagent-evidence-read-[A-Za-z0-9]+$/.test(basename(startupRoot)) && typeof nonce === 'string' && /^[a-f0-9]{64}$/.test(nonce)) {
    const fd = openSync(join(startupRoot, '.evidence-reader-owner'), constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const marker = fstatSync(fd);
      const bytes = Buffer.alloc(64);
      if (marker.isFile() && marker.size === 64 && (marker.mode & 0o777) === 0o600 &&
          (typeof process.getuid !== 'function' || marker.uid === process.getuid()) &&
          readSync(fd, bytes, 0, bytes.length, 0) === bytes.length && bytes.toString('utf8') === nonce) {
        ownedStartupRoot = startupRoot;
        startupIdentity = statSync('.');
      }
    } finally { closeSync(fd); }
  }
} catch {
  // A direct/manual invocation owns no directory and must never remove its cwd.
}
try {
  let requestText = '';
  for await (const chunk of process.stdin) {
    requestText += chunk;
    if (Buffer.byteLength(requestText) > MAX_REQUEST) throw new Error('invalid_request');
  }
  const request = JSON.parse(requestText);
  if (!request || typeof request !== 'object' || typeof request.root !== 'string' || !VALID_OPERATIONS.includes(request.operation)) throw new Error('invalid_request');
  if (request.operation === 'sdk-log-tail') {
    if (request.name !== 'app.log' && request.name !== 'sdk.log') throw new Error('invalid_request');
    if (!Number.isSafeInteger(request.limit) || request.limit < 1 || request.limit > 10 * 1024 * 1024) throw new Error('invalid_request');
    const directory = openSafeDirectory(request.root, ['host', 'bos-sdk']);
    const { fd, validate } = directory.openFile(request.name);
    try {
      const sample = readSdkTail(fd, request.limit);
      validate();
      process.stdout.write(JSON.stringify(sample));
    } finally { closeSync(fd); }
    return;
  }
  if (request.operation === 'logs') {
    const directory = openSafeDirectory(request.root);
    const names = directory.list();
    if (names.length > 4096) throw new Error('directory_budget');
    const selected = names.filter(name => /^(?:bos|omp)\.\d{4}-\d{2}-\d{2}\.\d+\.log(?:\.\d+)?$/.test(name))
      .map(name => ({ name, stat: directory.lstat(name) })).filter(item => item.stat.isFile())
      .sort((a, b) => (b.stat.mtimeNs > a.stat.mtimeNs ? 1 : b.stat.mtimeNs < a.stat.mtimeNs ? -1 : b.name.localeCompare(a.name, 'en', { numeric: true })));
    const files = [];
    for (const item of selected.slice(0, 4)) {
      const { fd, validate } = directory.openFile(item.name);
      try {
        const identity = fstatSync(fd, { bigint: true });
        if (!identity.isFile() || !sameFileIdentity(identity, item.stat)) throw new Error('source_changed');
        const before = fstatSync(fd);
        const length = Math.min(before.size, 256 * 1024);
        const data = Buffer.alloc(length);
        const start = before.size - length;
        let offset = 0;
        while (offset < length) {
          const count = readSync(fd, data, offset, length - offset, start + offset);
          if (!count) throw new Error('source_changed');
          offset += count;
        }
        const after = fstatSync(fd);
        validate();
        files.push({ data: data.toString('base64'), truncated: start > 0,
          changed: before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs });
      } finally { closeSync(fd); }
    }
    process.stdout.write(JSON.stringify({ files, limited: selected.length > 4 }));
    return;
  }
  if (request.operation === 'names') {
    const names = openSafeDirectory(request.root).list();
    if (names.length > 4096 || Buffer.byteLength(JSON.stringify(names)) > MAX_REQUEST) throw new Error('directory_budget');
    process.stdout.write(JSON.stringify({ names }));
  } else {
    let relative = request.path;
    let directory;
    if (request.operation === 'latest' || request.operation === 'latest-tail' || request.operation === 'latest-full' || request.operation === 'session-window') {
      directory = openSafeDirectory(request.root);
      const names = directory.list().filter(name => /^[^/\\]+\.jsonl$/.test(name)).sort().reverse();
      if (names.length > 4096) throw new Error('directory_budget');
      if (!names.length) { process.stdout.write(JSON.stringify({ missing: true })); return; }
      relative = names[0];
      request.multiple = names.length > 1;
    }
    if (typeof relative !== 'string') throw new Error('invalid_request');
    if (['desktop-tail', 'desktop-window'].includes(request.operation) && !/^(?:desktop(?:-startup)?|main-console|renderer-console|sdk-calls)\.log(?:\.[12])?$/.test(relative) && !/^(?:boots\/[A-Za-z0-9_-]{1,64}\/|incidents\/[A-Za-z0-9_-]{1,64}\/evidence\/)(?:(?:desktop(?:-startup)?|main-console|renderer-console|sdk-calls)\.log(?:\.[12])?|events\.jsonl|sdk\/(?:app|sdk)\.log(?:[._-][A-Za-z0-9._-]{1,64})?|omp\/stderr\.log(?:\.[12])?)$/.test(relative)) throw new Error('invalid_request');
    const parts = relative.split('/');
    if (parts.some(part => !part || part === '.' || part === '..' || part.includes('\\') || (process.platform === 'win32' && part.includes(':')))) throw new Error('path_traversal');
    directory ??= openSafeDirectory(request.root, parts.slice(0, -1));
    const { fd, validate } = directory.openFile(parts.at(-1));
    try {
      const before = fstatSync(fd);
      const limit = request.limit;
      if (!before.isFile() || !Number.isSafeInteger(limit) || limit < 0 || limit > MAX_FILE) throw new Error('invalid_request');
      if (request.operation === 'desktop-window') { writeDesktopWindow(fd, before, request, validate); return; }
      if (request.operation === 'session-window') {
        if (!Number.isSafeInteger(request.from) || !Number.isSafeInteger(request.to) || request.from < 0 || request.from > request.to) throw new Error('invalid_request');
        const block = Buffer.alloc(64 * 1024), records = [];
        let position = 0, carry = [], carryBytes = 0, discarding = false, header, bytes = 0, head = 0, omitted = 0, capacityTrimmed = false;
        const accept = line => {
          try {
            const value = JSON.parse(line.toString('utf8'));
            if (value.type === 'session' && !header) {
              header = Buffer.concat([line, Buffer.from('\n')]);
              if (header.length > 64 * 1024 || header.length > limit) throw new Error('invalid_header');
              return;
            }
            const raw = value.timestamp ?? value.message?.timestamp;
            const at = typeof raw === 'number' ? raw : Date.parse(raw);
            if (!Number.isFinite(at) || at < request.from || at > request.to) { omitted++; return; }
            const data = Buffer.concat([line, Buffer.from('\n')]);
            if (data.length > limit - (header?.length ?? 0)) { omitted++; capacityTrimmed = true; return; }
            records.push(data); bytes += data.length;
            while (bytes > limit - (header?.length ?? 0)) { bytes -= records[head].length; records[head++] = null; omitted++; capacityTrimmed = true; }
            if (head > 1024) { records.splice(0, head); head = 0; }
          } catch (error) { if (error.message === 'invalid_header') throw error; omitted++; }
        };
        // Bound scanning independently of the source's lifetime size. Preserve
        // the identity header even when only the most recent file tail is read.
        if (before.size > 128 * 1024 * 1024) {
          const first = Buffer.alloc(Math.min(before.size, 64 * 1024));
          const count = readSync(fd, first, 0, first.length, 0);
          for (const line of first.subarray(0, count).toString('utf8').split('\n').slice(0, 2)) {
            try { if (JSON.parse(line).type === 'session') accept(Buffer.from(line)); } catch { /* validated below */ }
          }
          position = before.size - 128 * 1024 * 1024;
          discarding = true; omitted++; capacityTrimmed = true;
        }
        while (position < before.size) {
          const count = readSync(fd, block, 0, Math.min(block.length, before.size - position), position);
          if (!count) throw new Error('source_changed');
          position += count;
          let start = 0;
          for (let index = 0; index < count; index++) if (block[index] === 10) {
            if (!discarding) {
              if (carryBytes + index - start <= limit) accept(Buffer.concat([...carry, block.subarray(start, index)]));
              else { omitted++; capacityTrimmed = true; }
            }
            carry = []; carryBytes = 0; discarding = false; start = index + 1;
          }
          if (!discarding) {
            carry.push(Buffer.from(block.subarray(start, count))); carryBytes += count - start;
            if (carryBytes > limit) { carry = []; carryBytes = 0; discarding = true; omitted++; capacityTrimmed = true; }
          }
        }
        if (carryBytes) omitted++;
        if (!header) throw new Error('invalid_header');
        const after = fstatSync(fd);
        validate();
        process.stdout.write(JSON.stringify({ data: Buffer.concat([header, ...records.slice(head)]).toString('base64'), size: before.size,
          changed: before.size !== after.size || before.mtimeMs !== after.mtimeMs, truncated: omitted > 0, capacityTrimmed, omitted }));
        return;
      }
      if (request.expectedSize !== undefined && before.size !== request.expectedSize) throw new Error('size_mismatch');
      const tail = request.operation === 'latest-tail' || request.operation === 'desktop-tail';
      if (before.size > limit && request.operation !== 'latest' && !tail) throw new Error('read_budget');
      const data = Buffer.alloc(Math.min(before.size, limit));
      let offset = 0;
      const start = tail ? Math.max(0, before.size - data.length) : 0;
      while (offset < data.length) {
        const count = readSync(fd, data, offset, data.length - offset, start + offset);
        if (!count) throw new Error('source_changed');
        offset += count;
      }
      const after = fstatSync(fd);
      const changed = before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs;
      if (changed && request.operation !== 'latest' && !tail) throw new Error('source_changed');
      let header;
      if (request.operation === 'latest-tail') {
        const first = Buffer.alloc(Math.min(before.size, 64 * 1024));
        const count = readSync(fd, first, 0, first.length, 0);
        const lines = first.subarray(0, count).toString('utf8').split('\n');
        const leading = JSON.parse(lines[0]);
        const sessionLine = leading.type === 'title' ? lines[1] : lines[0];
        const sessionHeader = JSON.parse(sessionLine);
        if (sessionHeader.type !== 'session') throw new Error('invalid_header');
        header = Buffer.from(sessionLine, 'utf8').toString('base64');
      }
      validate();
      process.stdout.write(JSON.stringify({ data: data.toString('base64'), size: before.size, changed, multiple: request.multiple === true,
        ...(tail ? { header, truncated: start > 0 } : {}) }));
    } finally { closeSync(fd); }
  }
} catch (error) {
  process.stdout.write(JSON.stringify({ error: error && typeof error === 'object' && 'code' in error ? String(error.code) : String(error.message || error) }));
  process.exitCode = 1;
}
finally {
  if (ownedStartupRoot && startupIdentity) {
    try {
      process.chdir('/');
      const current = lstatSync(ownedStartupRoot);
      if (current.isDirectory() && current.dev === startupIdentity.dev && current.ino === startupIdentity.ino) {
        rmSync(ownedStartupRoot, { recursive: true, force: true });
      }
    } catch {
      // Main also owns staging cleanup if the parent worker or this child is interrupted.
    }
  }
}
}
await main();
