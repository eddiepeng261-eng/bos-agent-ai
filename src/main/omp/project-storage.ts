import { isAbsolute, join } from "node:path";
import { existsSync } from "node:fs";
import { writeAtomicFile } from "../../infrastructure/atomic-file";
import type { OmpSessionOptions } from "./process-contract";

/** Main owns the project identity; OMP owns memory contents and its backend switch. */
export function canUseProjectMemory(session: OmpSessionOptions): boolean {
  return session.kind !== "chat" && session.permissionProfile === "default" &&
    session.sandboxMode !== "read-only" && !session.workspaceMissing && session.memoryEnabled !== false;
}

export function prepareProjectStorage(session: OmpSessionOptions) {
  const project = session.sandboxSourceCwd ?? session.cwd;
  if (!isAbsolute(project)) throw new Error("Project storage requires an absolute workspace");
  const memory = canUseProjectMemory(session) ? session.projectMemory : undefined;
  const names = ["config.yml", "config.yaml"];
  // A fresh worktree may not contain the source project's untracked config.
  // Preserve an execution checkout's own config when it has one.
  const sourceConfigPath = !session.workspaceMissing && session.kind !== "chat" && project !== session.cwd &&
    !names.some(name => existsSync(join(session.cwd, ".bosagent", name)))
    ? names.map(name => join(project, ".bosagent", name)).find(path => existsSync(path)) : undefined;
  const configPath = join(session.sessionDirectory, "bosagent-project-config.json");
  // The final CLI overlay pins storage without editing the user's project config.
  // Read-only and missing-workspace sessions must not start background writers.
  // Bosagent pins OMP without optional fastembed (~270MB) and runs under Seatbelt;
  // disable vector embeddings so first-turn recall stays on local FTS instead of
  // attempting runtime `bun install fastembed` / HuggingFace downloads.
  writeAtomicFile(configPath, JSON.stringify(memory
    ? { mnemopi: { dbPath: join(memory.root, "mnemopi", "mnemopi.db"), autoRetain: false, noEmbeddings: true }, autolearn: { enabled: false } }
    : { memory: { backend: "off" } }));
  return { memory, sourceConfigPath, configPath };
}
