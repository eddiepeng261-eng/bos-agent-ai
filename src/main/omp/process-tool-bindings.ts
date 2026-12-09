import type { GlobalMemoryHooks } from "../../shared/global-memory";
import type { OmpSessionOptions } from "./process-contract";
import type { OmpScheduledToolHooks } from "./host-tool-hooks";
import { issueScopedCommandBinding } from "./session-sandbox";
import { canUseProjectMemory } from "./project-storage";

type ReadHooks = Pick<OmpScheduledToolHooks, "issue" | "revoke">;
export type ProcessToolHooks = {
  scheduledTools?: OmpScheduledToolHooks; projectTools?: OmpScheduledToolHooks;
  mcpTools?: OmpScheduledToolHooks; skillTools?: OmpScheduledToolHooks; scopedTools?: OmpScheduledToolHooks;
  figmaTools?: ReadHooks; cuaTools?: ReadHooks; referenceTools?: ReadHooks;
  memoryTools?: GlobalMemoryHooks & {
    prepareProjectMemory?(cwd: string, session: string, generation: string): Promise<OmpSessionOptions["projectMemory"]>;
    projectSourceChanged?(session: string, generation: string): Promise<boolean>;
  };
};

export async function prepareProcessProjectMemory(
  hooks: ProcessToolHooks["memoryTools"], session: OmpSessionOptions, id: string, generation: string,
) {
  if (!canUseProjectMemory(session)) return;
  if (hooks?.prepareProjectMemory)
    return hooks.prepareProjectMemory(session.sandboxSourceCwd ?? session.cwd, id, generation);
  return session.projectMemory;
}

/** Issue all process capabilities from the same immutable session and generation. */
export function issueProcessTools(options: ProcessToolHooks, sessionId: string, generation: string, session: OmpSessionOptions) {
  const fullAccess = session.sandboxMode === "danger-full-access";
  const work = session.kind !== "chat", writable = work && session.permissionProfile === "default" && session.sandboxMode !== "read-only";
  return {
    memoryEnabled: session.memoryEnabled !== false && (options.memoryTools?.enabled?.() ?? true),
    scheduledToolBinding: options.scheduledTools?.issue(sessionId, generation, session.permissionProfile, fullAccess) ?? undefined,
    projectRenameBinding: writable ? options.projectTools?.issue(sessionId, generation, "default", fullAccess) ?? undefined : undefined,
    referenceBinding: options.referenceTools?.issue(sessionId, generation, session.permissionProfile) ?? undefined,
    figmaToolBinding: work ? options.figmaTools?.issue(sessionId, generation, session.permissionProfile) ?? undefined : undefined,
    cuaToolBinding: writable ? options.cuaTools?.issue(sessionId, generation, session.permissionProfile) ?? undefined : undefined,
    mcpCreateBinding: work && session.sandboxMode !== "read-only" ? options.mcpTools?.issue(sessionId, generation, session.permissionProfile, fullAccess) ?? undefined : undefined,
    skillToolBinding: work && session.sandboxMode !== "read-only" &&
      (!session.expertContext?.snapshot.toolAllowlist.length || session.expertContext.snapshot.toolAllowlist.includes("write"))
      ? options.skillTools?.issue(sessionId, generation, session.permissionProfile, fullAccess) ?? undefined : undefined,
    scopedCommandBinding: issueScopedCommandBinding(options.scopedTools, sessionId, generation, session),
    globalMemoryBinding: !session.workspaceMissing
      ? options.memoryTools?.issue(sessionId, generation, work && !writable) ?? undefined : undefined,
  };
}
