import { createHash } from "node:crypto";
import { lstat, mkdir, readdir, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readWorkspaceIdentity, type WorkspaceIdentity } from "./workspace-identity";

export function projectMemoryFolderId(identity: WorkspaceIdentity): string {
  return createHash("sha256")
    .update(JSON.stringify([identity.dev, identity.ino, identity.birthtimeNs]))
    .digest("hex");
}

export async function projectMemorySource(cwd: string) {
  const source = await realpath(cwd).catch(() => undefined);
  if (!source) return;
  const identity = await readWorkspaceIdentity(source);
  if (identity) return { source, identity, folderId: projectMemoryFolderId(identity) };
}

function fileInfo(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
}

async function checkDirectory(directory: string, create: boolean): Promise<void> {
  const info = await fileInfo(directory);
  if (info) {
    if (!info.isDirectory() || await realpath(directory) !== directory)
      throw new Error("memory.projectUnavailable");
    return;
  }
  await checkDirectory(dirname(directory), create);
  if (create) {
    await mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
    await checkDirectory(directory, false);
  }
}

async function checkDatabase(directory: string) {
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    const info = await fileInfo(join(directory, "mnemopi.db" + suffix));
    if (info && !info.isFile()) throw new Error("memory.projectUnavailable");
  }
}

export async function projectMemoryDirectory(
  namespaceRoot: string, scope: string, folderId: string, create = false,
): Promise<string> {
  const root = join(namespaceRoot, scope, "projects", folderId);
  const databaseRoot = join(root, "mnemopi");
  await checkDirectory(databaseRoot, create);
  if (create) {
    await checkDatabase(databaseRoot);
    const banks = join(databaseRoot, "banks");
    const info = await fileInfo(banks);
    if (info) {
      if (!info.isDirectory()) throw new Error("memory.projectUnavailable");
      const entries = await readdir(banks, { withFileTypes: true });
      if (entries.length > 64) throw new Error("memory.limit");
      for (const entry of entries) {
        if (entry.isSymbolicLink()) throw new Error("memory.projectUnavailable");
        if (entry.isDirectory()) await checkDatabase(join(banks, entry.name));
      }
    }
  }
  return root;
}
