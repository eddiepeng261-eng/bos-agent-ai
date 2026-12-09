import type { AskAnswer } from "../../shared/ask";
import type { ApprovalScope, LocalToolRiskResult } from "../../shared/permissions";
import type { AgentState } from "../../shared/agent";

export type OmpUiTarget = { readonly processGeneration?: string } & (
  | {
      sessionId: string;
      requestId: string;
      method: "confirm" | "select" | "input" | "editor" | "ask";
      cancelled: true;
    }
  | { sessionId: string; requestId: string; method: "ask"; answers: AskAnswer[]; }
  | { sessionId: string; requestId: string; method: "ask"; intermediate: true; }
  | {
      sessionId: string;
      requestId: string;
      method: "confirm";
      confirmed: boolean;
    }
  | {
      sessionId: string;
      requestId: string;
      method: "select" | "input" | "editor";
      value: string;
      approvalScope?: ApprovalScope;
    });

/** Reject stale decisions before the projection consumes its pending request. */
export function assertPendingUiResponse<T extends { sessionId: string; generation: number }>(
  request: T | undefined, state: AgentState, sessionId: string, id: string, generation: number,
): asserts request is T {
    if (
      !request ||
      request.sessionId !== sessionId ||
      request.generation !== generation ||
      state.generation !== generation ||
      !state.ui.some((item) => item.id === id)
    )
      throw new Error("Approval request is no longer pending for this session");
}

const approvalScopeForChoice: Record<string, ApprovalScope> = {
  "allow-once": "once",
  "allow-session": "session",
  "allow-workspace": "workspace",
};

export function isApprovalScopeChoice(value: string): boolean {
  return value in approvalScopeForChoice;
}

export type ToolApprovalTarget = Extract<OmpUiTarget, { value: string }>;

/** Validate the offered tool decision without changing pending approval state. */
export function toolApprovalTarget(
  request: {
    sessionId: string;
    requestId: string;
    readonly processGeneration?: string;
    toolName?: string;
    rememberableTool?: boolean;
    approvalPolicy?: Pick<LocalToolRiskResult, "reasonCode">;
  },
  value: string | boolean | null,
): ToolApprovalTarget {
  const { sessionId } = request;
  const provenance = request.processGeneration ? { processGeneration: request.processGeneration } : {};
  if (
    request.toolName === "computer" &&
    request.approvalPolicy?.reasonCode === "computer-authorization"
  ) {
    if (value === "deny")
      return { sessionId, ...provenance, requestId: request.requestId, method: "select", value: "Deny" };
    if (value !== "allow-computer") throw new Error("Approval choice is invalid");
    return {
      sessionId,
      ...provenance,
      requestId: request.requestId,
      method: "select",
      value: "Approve",
      approvalScope: "once",
    };
  }
  const approvalScope =
    typeof value === "string" ? approvalScopeForChoice[value] : undefined;
  if (value === "deny") {
    return {
      sessionId,
      ...provenance,
      requestId: request.requestId,
      method: "select",
      value: "Deny",
    };
  }
  if (!approvalScope) throw new Error("Approval choice is invalid");
  if (["computer", "eval"].includes(request.toolName ?? "") && approvalScope === "workspace")
    throw new Error("此操作不能使用工作区授权。");
  if (approvalScope !== "once" && !request.rememberableTool)
    throw new Error("Approval scope is not available for this tool");
  return {
    sessionId,
    ...provenance,
    requestId: request.requestId,
    method: "select",
    value: "Approve",
    approvalScope,
  };
}
