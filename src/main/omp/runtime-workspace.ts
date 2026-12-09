import { lstat, mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";

/** Process-only cwd for a missing binding. Never publish it as a project file root. */
export async function prepareRuntimeWorkspace(sessionRoot: string, sessionId: string): Promise<string> {
  const directory = join(sessionRoot, sessionId);
  const workspace = join(directory, "runtime-workspace");
  for (const path of [sessionRoot, directory, workspace]) {
    await mkdir(path, { recursive: true, mode: 0o700 });
    const info = await lstat(path);
    if (!info.isDirectory() || info.isSymbolicLink())
      throw new Error("Session runtime workspace must be a private directory");
  }
  return realpath(workspace);
}
