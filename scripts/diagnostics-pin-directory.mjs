import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';

export const sameFileIdentity = (a, b) => a.ino !== 0n && a.dev === b.dev && a.ino === b.ino;

function validateRelativePart(part) {
  if (typeof part !== 'string' || !part || part === '.' || part === '..' ||
      part.includes('/') || part.includes('\\') || part.includes('\0') ||
      (process.platform === 'win32' && part.includes(':'))) {
    throw new Error('path_traversal');
  }
}

function ancestorDirectories(directory) {
  const directories = [];
  for (let current = directory; ; current = dirname(current)) {
    directories.unshift(current);
    if (current === dirname(current)) break;
  }
  return directories;
}

// Only standalone helper processes may change cwd. Never import this into Main/Worker execution.
export function pinDirectoryComponent(part) {
  const fd = openSync(part, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const opened = fstatSync(fd);
    process.chdir(part);
    const current = statSync('.');
    if (current.dev !== opened.dev || current.ino !== opened.ino) throw new Error('directory_changed');
  } finally { closeSync(fd); }
}
export function pinDirectory(root) {
  if (process.platform === 'win32' || !constants.O_NOFOLLOW || !constants.O_DIRECTORY) throw new Error('secure_directory_unsupported');
  if (typeof root !== 'string' || !root.startsWith('/')) throw new Error('invalid_request');
  if (process.platform === 'darwin') {
    for (const alias of ['/tmp', '/var']) {
      if (root === alias || root.startsWith(alias + '/')) {
        const canonical = realpathSync(alias);
        if (canonical !== '/private' + alias) throw new Error('unsafe_system_alias');
        root = canonical + root.slice(alias.length);
        break;
      }
    }
  }
  const components = root.split('/').filter(Boolean);
  if (components.some(part => part === '.' || part === '..' || part.includes('\\'))) throw new Error('path_traversal');
  process.chdir('/');
  for (const part of components) pinDirectoryComponent(part);
  return statSync('.');
}

export function inspectWindowsAncestors(root, relativeParts = []) {
  for (const part of relativeParts) validateRelativePart(part);
  if (typeof root !== 'string' || !isAbsolute(root) || root.includes('\0')) throw new Error('invalid_request');
  const directory = relativeParts.length ? join(resolve(root), ...relativeParts) : resolve(root);
  const directories = ancestorDirectories(directory);
  const inspect = () => directories.map(parent => {
    const entry = lstatSync(parent, { bigint: true });
    if (!entry.isDirectory() || entry.isSymbolicLink()) throw new Error('directory_changed');
    return entry;
  });
  const entries = inspect();
  const verify = () => {
    if (!inspect().every((entry, index) => sameFileIdentity(entries[index], entry)))
      throw new Error('source_changed');
  };
  return { directory, entries, identity: entries.at(-1), inspect, verify };
}

function openWindowsSafeDirectory(root, relativeParts) {
  const { directory, verify } = inspectWindowsAncestors(root, relativeParts);
  return {
    list() {
      const names = readdirSync(directory);
      verify();
      return names;
    },
    lstat(name) {
      validateRelativePart(name);
      const info = lstatSync(join(directory, name), { bigint: true });
      verify();
      return info;
    },
    openFile(name) {
      validateRelativePart(name);
      const filePath = join(directory, name);
      const source = lstatSync(filePath, { bigint: true });
      if (!source.isFile()) throw new Error(source.isSymbolicLink() ? 'ELOOP' : 'invalid_request');
      const fd = openSync(filePath, constants.O_RDONLY);
      const validate = () => {
        const opened = fstatSync(fd, { bigint: true });
        if (!opened.isFile() || !sameFileIdentity(source, opened)) throw new Error('source_changed');
        if (!sameFileIdentity(opened, lstatSync(filePath, { bigint: true }))) throw new Error('source_changed');
        verify();
      };
      try { validate(); } catch (error) { closeSync(fd); throw error; }
      return { fd, validate };
    },
  };
}

export function openSafeDirectory(root, relativeParts = []) {
  for (const part of relativeParts) validateRelativePart(part);
  if (process.platform === 'win32') return openWindowsSafeDirectory(root, relativeParts);
  if (!constants.O_NOFOLLOW || !constants.O_DIRECTORY) throw new Error('secure_read_unsupported');
  if (typeof root !== 'string' || !root.startsWith('/') || root.includes('\0')) throw new Error('invalid_request');
  pinDirectory(root);
  for (const part of relativeParts) pinDirectoryComponent(part);
  return {
    list: () => readdirSync('.'),
    lstat(name) {
      validateRelativePart(name);
      return lstatSync(name, { bigint: true });
    },
    openFile(name) {
      validateRelativePart(name);
      const source = lstatSync(name, { bigint: true });
      if (!source.isFile()) throw new Error(source.isSymbolicLink() ? 'ELOOP' : 'invalid_request');
      const fd = openSync(name, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const validate = () => {
        const opened = fstatSync(fd, { bigint: true });
        if (!opened.isFile() || !sameFileIdentity(source, opened)) throw new Error('source_changed');
      };
      try { validate(); } catch (error) { closeSync(fd); throw error; }
      return { fd, validate };
    },
  };
}
