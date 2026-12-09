import type { BosagentRuntimeEvent } from "../../transport/omp-event-projector";
import type { OmpScheduledToolHooks } from "./host-tool-hooks";

/** Associate host-owned effects with the exact native approval request. */
export function observeHostApproval(sessionId: string, generation: string,
  event: Extract<BosagentRuntimeEvent, { type: "runtime.ui-request" }>, hooks: {
    project?: OmpScheduledToolHooks; mcp?: OmpScheduledToolHooks; skill?: OmpScheduledToolHooks;
    scheduled?: OmpScheduledToolHooks; scoped?: OmpScheduledToolHooks;
  }): { hostTools?: OmpScheduledToolHooks; scheduledApproval?: Promise<void> } {
  if (event.approvalSource === "eval-prelude") return {};
  const name = event.toolName;
  const scoped = name === "run_scoped_command" || name === "scoped_file_write";
  const hostTools = scoped ? hooks.scoped : name === "rename_project_folder" ? hooks.project :
    name === "create_mcp_server" ? hooks.mcp : name === "install_skill" ? hooks.skill : hooks.scheduled;
  if (!["create_scheduled_task", "manage_scheduled_tasks", "rename_project_folder", "create_mcp_server", "install_skill", "run_scoped_command", "scoped_file_write"].includes(name ?? "") ||
      !event.toolCallId || !event.approvalArgs) return { hostTools };
  let params: unknown;
  try { params = JSON.parse(event.approvalArgs); } catch { params = null; }
  const scheduledApproval = hostTools?.observeApproval(sessionId, generation, {
    requestId: event.requestId, toolCallId: event.toolCallId, toolName: name!, params, nativeSubagentId: event.nativeSubagentId,
  }).catch(error => { if (scoped) throw error; });
  if (scheduledApproval) void scheduledApproval.catch(() => undefined);
  return { hostTools, scheduledApproval };
}
