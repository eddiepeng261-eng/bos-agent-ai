import { constants, openSync, closeSync, fstatSync, readSync, writeSync, fsyncSync, renameSync, unlinkSync, statSync, lstatSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { inspectWindowsAncestors, openSafeDirectory, pinDirectory, sameFileIdentity } from './diagnostics-pin-directory.mjs';

export function atomicSaveSession(send) {
  const isWin32 = process.platform === 'win32';
  let phase = 'initial', temp, tempIdentity, source, output, directory, privateIdentity, destinationIdentity, destinationName;
  let privateCheck, destinationCheck, validateSource;
  const close = () => {
    if (source !== undefined) { try { closeSync(source); } catch {} finally { source = undefined; } }
    if (output !== undefined) { try { closeSync(output); } catch {} finally { output = undefined; } }
  };
  const cleanup = () => {
    close();
    if (temp) {
      try {
        if (isWin32) destinationCheck?.verify();
        const current = lstatSync(temp, { bigint: true });
        if (current.isFile() && !current.isSymbolicLink() && sameFileIdentity(current, tempIdentity)) unlinkSync(temp);
      } catch { /* Never remove a replacement directory entry or a user-saved ZIP. */ }
      temp = undefined;
    }
  };
  const checkDestination = () => {
    if (isWin32) {
      let currentPrivate, currentEntries;
      try { currentPrivate = privateCheck.inspect().at(-1); currentEntries = destinationCheck.inspect(); }
      catch { throw new Error('conflict'); }
      if (!sameFileIdentity(currentPrivate, privateIdentity)) throw new Error('conflict');
      if (currentEntries.some(entry => sameFileIdentity(entry, privateIdentity))) throw new Error('unauthorized');
      if (!currentEntries.every((entry, index) => sameFileIdentity(destinationCheck.entries[index], entry))) throw new Error('conflict');
      return;
    }
    const current = statSync('.');
    if (current.dev !== destinationIdentity.dev || current.ino !== destinationIdentity.ino) throw new Error('conflict');
    // Inspect actual pinned ancestors, never an earlier canonical string.
    let ancestor = '.', previous;
    for (;;) {
      const info = statSync(ancestor);
      if (info.dev === privateIdentity.dev && info.ino === privateIdentity.ino) throw new Error('unauthorized');
      if (previous && info.dev === previous.dev && info.ino === previous.ino) break;
      previous = info; ancestor += '/..';
    }
    process.chdir('.');
    if (process.cwd() !== directory) throw new Error('conflict');
    const selected = statSync(directory);
    if (selected.dev !== current.dev || selected.ino !== current.ino) throw new Error('conflict');
  };
  return message => {
    try {
      if (message?.type === 'abort') { cleanup(); phase = 'done'; send({ type: 'error', code: 'cancelled' }); return; }
      if (phase === 'initial' && message?.type === 'prepare') {
        phase = 'preparing';
        const r = message.request;
        if (!r || typeof r.source !== 'string' || basename(r.source) !== 'evidence.zip' || !isAbsolute(r.source) ||
            typeof r.destination !== 'string' || !isAbsolute(r.destination) || typeof r.privateRoot !== 'string' ||
            !isAbsolute(r.privateRoot) || r.source.includes('\0') || r.destination.includes('\0') || r.privateRoot.includes('\0') ||
            !Number.isSafeInteger(r.expectedBytes) || r.expectedBytes < 22 || r.expectedBytes > 130 * 1024 * 1024 ||
            typeof r.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(r.sha256)) throw new Error('invalid');
        destinationName = basename(r.destination);
        if (!destinationName || ['.', '..'].includes(destinationName) || destinationName.includes('/') || destinationName.includes('\\') ||
            (isWin32 && destinationName.includes(':'))) throw new Error('invalid');
        if (isWin32) {
          privateCheck = inspectWindowsAncestors(r.privateRoot);
          privateIdentity = privateCheck.identity;
          const opened = openSafeDirectory(dirname(r.source)).openFile('evidence.zip');
          source = opened.fd;
          validateSource = opened.validate;
        } else {
          privateIdentity = pinDirectory(r.privateRoot);
          pinDirectory(dirname(r.source));
          source = openSync('evidence.zip', constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        }
        const before = fstatSync(source);
        if (!before.isFile() || before.size !== r.expectedBytes) throw new Error('conflict');
        if (isWin32) {
          try { destinationCheck = inspectWindowsAncestors(dirname(r.destination)); }
          catch (error) { throw error?.message === 'directory_changed' ? new Error('conflict') : error; }
          directory = destinationCheck.directory;
        } else {
          destinationIdentity = pinDirectory(dirname(r.destination));
          directory = process.cwd();
        }
        checkDestination();
        const candidate = `.bosagent-export-${randomUUID()}.tmp`;
        const tempPath = isWin32 ? join(directory, candidate) : candidate;
        output = isWin32
          ? openSync(tempPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600)
          : openSync(tempPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
        temp = tempPath;
        tempIdentity = fstatSync(output, { bigint: true });
        if (isWin32) {
          if (!tempIdentity.isFile() || !sameFileIdentity(tempIdentity, lstatSync(tempPath, { bigint: true }))) throw new Error('conflict');
          checkDestination();
        }
        const hash = createHash('sha256'), buffer = Buffer.alloc(Math.min(64 * 1024, r.expectedBytes));
        let position = 0;
        while (position < r.expectedBytes) {
          const count = readSync(source, buffer, 0, Math.min(buffer.length, r.expectedBytes - position), position);
          if (!count) throw new Error('conflict');
          if (position === 0 && (count < 4 || buffer.readUInt32LE(0) !== 0x04034b50)) throw new Error('invalid');
          hash.update(buffer.subarray(0, count));
          let offset = 0;
          while (offset < count) {
            const written = writeSync(output, buffer, offset, count - offset);
            if (!written) throw new Error('unavailable');
            offset += written;
          }
          position += count;
        }
        const after = fstatSync(source);
        if (hash.digest('hex') !== r.sha256 || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) throw new Error('conflict');
        if (isWin32) {
          try { validateSource(); } catch { throw new Error('conflict'); }
        }
        fsyncSync(output); close();
        phase = 'ready'; send({ type: 'ready' });
      } else if (phase === 'ready' && message?.type === 'commit') {
        checkDestination();
        const current = lstatSync(temp, { bigint: true });
        if (!current.isFile() || current.isSymbolicLink() || !sameFileIdentity(current, tempIdentity)) throw new Error('conflict');
        const target = isWin32 ? join(directory, destinationName) : destinationName;
        if (isWin32) {
          try {
            const existing = lstatSync(target, { bigint: true });
            if (existing.isSymbolicLink() || !existing.isFile()) throw new Error('conflict');
          } catch (error) {
            if (error?.code !== 'ENOENT') throw error;
          }
        }
        renameSync(temp, target); temp = undefined;
        phase = 'done'; send({ type: 'saved', path: join(directory, destinationName) });
      } else throw new Error('invalid');
    } catch (error) {
      cleanup(); phase = 'done';
      const code = ['ENOSPC', 'EDQUOT'].includes(error?.code) ? 'capacity' :
        ['invalid', 'conflict', 'unauthorized', 'cancelled'].includes(error?.message) ? error.message : 'unavailable';
      send({ type: 'error', code });
    }
  };
}
