import type { OmpScheduledToolHooks } from "./host-tool-hooks";
import { ScopedCommandBridge } from "./scoped-command-bridge";
import type { HostDiagnosticsAdapter } from "../diagnostics/host-adapter";
import { join } from "node:path";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

export async function startScopedCommandBridge(diagnostics?: Pick<HostDiagnosticsAdapter, "recordApproval">): Promise<ScopedCommandBridge | undefined> {
  if (process.platform !== "darwin") return undefined;
  let root: string | undefined;
  try {
    const { stdout } = await promisify(execFile)("/usr/bin/getconf", ["DARWIN_USER_TEMP_DIR"], { timeout: 5000, maxBuffer: 4096 });
    root = await mkdtemp(join(await realpath(stdout.trim()), "bosagent-scoped-"));
    const bridge = new ScopedCommandBridge(root, diagnostics, true);
    await bridge.start(); return bridge;
  } catch {
    if (root) await rm(root, { recursive: true, force: true }).catch(() => undefined);
    console.error("BOSAGENT_SCOPED_COMMAND_UNAVAILABLE"); return undefined;
  }
}

/** Resolve capabilities at call time: integrations initialize after the process host. */
export function desktopHostToolBindings(get: {
  scheduled(): OmpScheduledToolHooks | undefined;
  project(): OmpScheduledToolHooks | undefined;
  mcp(): OmpScheduledToolHooks | undefined;
  skill(): OmpScheduledToolHooks | undefined;
  figma(): Pick<OmpScheduledToolHooks, "issue" | "revoke"> | undefined;
  cua(): Pick<OmpScheduledToolHooks, "issue" | "revoke"> | undefined;
  scoped?(): OmpScheduledToolHooks | undefined;
}) {
  const deferred = (
    current: () => OmpScheduledToolHooks | undefined,
  ): OmpScheduledToolHooks => ({
    issue: (...args) => current()?.issue(...args) ?? null,
    observeApproval: async (...args) => {
      await current()?.observeApproval(...args);
    },
    resolveApproval: async (...args) => {
      await current()?.resolveApproval(...args);
    },
    revoke: (...args) => current()?.revoke(...args),
  });
  return {
    scheduledTools: deferred(get.scheduled),
    projectTools: deferred(get.project),
    mcpTools: deferred(get.mcp),
    skillTools: deferred(get.skill),
    scopedTools: deferred(() => get.scoped?.()),
    figmaTools: {
      issue: (...args: Parameters<OmpScheduledToolHooks["issue"]>) =>
        get.figma()?.issue(...args) ?? null,
      revoke: (...args: Parameters<OmpScheduledToolHooks["revoke"]>) =>
        get.figma()?.revoke(...args),
    },
    cuaTools: {
      issue: (...args: Parameters<OmpScheduledToolHooks["issue"]>) =>
        get.cua()?.issue(...args) ?? null,
      revoke: (...args: Parameters<OmpScheduledToolHooks["revoke"]>) =>
        get.cua()?.revoke(...args),
    },
  };
}

export function revokeHostTools(
  options: Partial<Record<"scheduledTools" | "projectTools" | "mcpTools" | "skillTools" | "scopedTools" | "figmaTools" | "referenceTools" | "cuaTools" | "memoryTools", Pick<OmpScheduledToolHooks, "revoke">>>,
  id: string,
  generation?: string,
): void {
  options.scheduledTools?.revoke(id, generation);
  options.projectTools?.revoke(id, generation);
  options.mcpTools?.revoke(id, generation);
  options.skillTools?.revoke(id, generation);
  options.scopedTools?.revoke(id, generation);
  options.figmaTools?.revoke(id, generation);
  options.referenceTools?.revoke(id, generation);
  options.cuaTools?.revoke(id, generation);
  options.memoryTools?.revoke(id, generation);
}
