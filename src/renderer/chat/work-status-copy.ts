import type { AgentStateView, UiRequestView } from "../../shared/agent";

type Translate = (key: string, values?: Record<string, string | number>) => string;

/** Label the same first request the composer displays, without inferring authorization. */
export function workRequestStatus(requests: readonly UiRequestView[], pendingTool = false): string {
  const toolApproval = (request: UiRequestView) => Boolean(request.toolCallId || (request.toolName && request.choices?.length));
  const request = requests.find(item => toolApproval(item) || item.kind === "select" || item.kind === "editor") ?? requests[0];
  if (!request) return pendingTool ? "workStatus.waitingApproval" : "workStatus.needsInput";
  const websiteApproval = request.kind === "select" && request.approvalPolicy !== undefined &&
    !request.questions && !request.toolName && !request.toolCallId && Boolean(
      request.choices?.some(choice => choice.id === "allow_run") &&
      request.choices.some(choice => choice.id === "deny") &&
      request.choices.every(choice => ["allow_run", "allow_persist", "deny"].includes(choice.id)));
  if (toolApproval(request) || websiteApproval) return "workStatus.waitingApproval";
  if (request.questions?.length || ["select", "editor", "input"].includes(request.kind)) return "workStatus.waitingResponse";
  return "workStatus.needsInput";
}

export function workRunStatus(status: AgentStateView["status"], requests: readonly UiRequestView[] = [], finalReplyReceived?: boolean | null): string {
  if (status === "waiting_input") return workRequestStatus(requests);
  if (status === "settled") return finalReplyReceived === false ? "workStatus.endedWithoutReply" : "workStatus.ended";
  const keys = { idle: "ready", starting: "preparing", running: "working", retrying: "retrying", compacting: "compacting", stopping: "stopping", stopped: "stopped", failed: "failed" } as const;
  return `workStatus.${keys[status]}`;
}

/** This is measured process time, never time spent waiting for a decision. */
export function workDuration(ms: number, t: Translate): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600), minutes = Math.floor(total / 60) % 60, seconds = total % 60;
  return [hours ? t("workStatus.hours", { count: hours }) : "", minutes ? t("workStatus.minutes", { count: minutes }) : "", seconds || (!hours && !minutes) ? t("workStatus.seconds", { count: seconds }) : ""].filter(Boolean).join(" ");
}
