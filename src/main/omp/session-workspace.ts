import { lstat, mkdir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { hasOmpConversation } from "./history-store";
import type { OmpDataPaths } from "./data-paths";
import type { OmpSessionIndexStore } from "./session-index";
import { resolvePathAlias } from "../../infrastructure/review-fs";
import type { DesktopState } from "./desktop-state";

async function createSessionDirectory(root: string): Promise<string> {
  for (;;) {
    const timestamp = new Date().toISOString().replace(/[-:.]/gu, "");
    const directory = join(root, timestamp);
    try {
      await mkdir(directory, { recursive: false, mode: 0o700 });
      return directory;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
  }
}

export async function createSessionWorkspaceDirectory(
  workspaceRoot: string,
): Promise<string> {
  const root = await realpath(workspaceRoot);
  const directory = await createSessionDirectory(root);
  const directoryInfo = await lstat(directory);
  const canonicalDirectory = await realpath(directory);
  const fromRoot = relative(root, canonicalDirectory);
  if (
    !directoryInfo.isDirectory() ||
    !fromRoot ||
    fromRoot === ".." ||
    fromRoot.startsWith(`..${sep}`) ||
    isAbsolute(fromRoot)
  )
    throw new Error("会话工作目录无效。");
  return canonicalDirectory;
}

/** Give a Work session without a folder its own output directory under the default workspace. */
export async function prepareSessionWorkspace(options: {
  sessionId: string;
  firstMessage?: string;
  paths: OmpDataPaths;
  index: OmpSessionIndexStore;
  readState(): Promise<DesktopState>;
  workspaceChanged(sessionId: string): void;
}): Promise<void> {
  const { firstMessage, sessionId, paths, index } = options;
  if (firstMessage === undefined || !firstMessage.trim()) return;

  const record = await index.get(sessionId);
  const meta = (await options.readState()).sessionMeta[sessionId];
  if (!record || record.kind === "chat" || record.worktree ||
      !meta?.systemWorkspace || !meta.unbound)
    return;

  const workspaceRoot = await realpath(join(paths.userDataRoot, "workspace"));
  if (resolvePathAlias(record.cwd) !== resolvePathAlias(workspaceRoot)) return;
  if (await hasOmpConversation(paths.sessionRoot, sessionId)) return;

  const canonicalDirectory = await createSessionWorkspaceDirectory(workspaceRoot);
  await index.setCwd(sessionId, canonicalDirectory);
  options.workspaceChanged(sessionId);
}
