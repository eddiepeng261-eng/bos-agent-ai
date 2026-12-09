import type { OmpSessionOptions, OmpSandboxMode } from "./process-contract";
import { cliSandboxReadPaths } from "./cli-sandbox-paths";
import { dirname, join } from "node:path";
import { macosSeatbeltWritableRoots } from "./macos-seatbelt";
import type { OmpScheduledToolHooks } from "./host-tool-hooks";

export function scopedCommandWriteRoots(options: OmpSessionOptions): string[] {
  return macosSeatbeltWritableRoots({ mode: "workspace-write", workspacePath: options.cwd,
    runtimeDirectory: dirname(options.ompConfigDirectory), sessionDirectory: options.sessionDirectory,
    tempDirectory: join(options.sessionDirectory, "tmp"), additionalWritePaths: options.executionSandbox?.additionalWritePaths });
}

/** Issue only when the active session and its frozen expert permit execution. */
export function issueScopedCommandBinding(hooks: OmpScheduledToolHooks | undefined,
  sessionId: string, generation: string, options: OmpSessionOptions) {
  if (options.kind === "chat" || options.permissionProfile !== "default" ||
      options.executionSandbox?.kind !== "macos-seatbelt" || options.sandboxMode === "read-only" ||
      options.sandboxMode === "danger-full-access" ||
      (options.expertContext?.snapshot.toolAllowlist.length && !options.expertContext.snapshot.toolAllowlist.includes("bash")))
    return undefined;
  return hooks?.issue(sessionId, generation, "default", false,
    { cwd: options.cwd, writeRoots: scopedCommandWriteRoots(options) }) ?? undefined;
}

/** Build one process's boundary from its authorized sources and host resources. */
export function sessionSandbox(
  options: OmpSessionOptions,
  sandboxMode: OmpSandboxMode,
  sessionCwd: string | undefined,
  expertDirectory: string,
  sourceFolders: string[],
  sandboxPaths?: { readPaths?: string[]; writePaths?: string[] },
): OmpSessionOptions {
  const prepared = { ...options, sourceFolders };
  if (process.platform !== "darwin" || sandboxMode === "danger-full-access")
    return prepared;
  return {
    ...prepared,
    executionSandbox: {
      ...options.executionSandbox,
      kind: "macos-seatbelt",
      additionalReadPaths: [
        options.sandboxSourceCwd,
        sessionCwd,
        expertDirectory,
        ...sourceFolders,
        ...cliSandboxReadPaths(
          process.env.PATH,
          process.env.HOME,
          process.env.NVM_DIR,
        ),
        ...(sandboxPaths?.readPaths ?? []),
      ].filter((path): path is string => Boolean(path)),
      additionalWritePaths: [
        options.sandboxSourceCwd,
        sessionCwd,
        ...sourceFolders,
        ...(sandboxPaths?.writePaths ?? []),
      ].filter((path): path is string => Boolean(path)),
    },
  };
}
