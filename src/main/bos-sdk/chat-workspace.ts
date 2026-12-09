import { realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { OmpSessionIndexStore } from "../omp/session-index";

// The legacy workspace may not exist yet. Resolve its parent too (e.g. macOS /var).
async function canonicalPath(path: string): Promise<string> {
  return realpath(path).catch(async () =>
    join(await realpath(dirname(path)), basename(path)),
  );
}

/** Repair only the known shared/project paths used by the old SDK Chat importer. */
export async function restoreSdkChatWorkspaces(
  index: OmpSessionIndexStore,
  sessionRoot: string,
  importedPaths: string[],
): Promise<void> {
  const roots = new Set(
    await Promise.all(
      importedPaths.map((path) => canonicalPath(path).catch(() => path)),
    ),
  );
  for (const record of await index.list()) {
    if (
      record.kind !== "chat" ||
      !record.sdkConversation ||
      record.permissionProfile !== "ask" ||
      record.worktree
    )
      continue;
    if (!roots.has(await canonicalPath(record.cwd).catch(() => record.cwd)))
      continue;
    await index.repairSdkChatWorkspace(
      record.sessionId,
      sessionRoot,
      record.cwd,
    );
  }
}
