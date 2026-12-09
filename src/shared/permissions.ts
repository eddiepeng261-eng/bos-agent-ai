import type { InteractionMode } from "./agent";

export const APPROVAL_SCOPES = ["once", "session", "workspace"] as const;
export type ApprovalScope = (typeof APPROVAL_SCOPES)[number];

export const LOCAL_TOOL_RISKS = [
  "read-only",
  "ordinary-mutation",
  "sensitive",
  "critical",
  "unclassified",
] as const;
export type LocalToolRisk = (typeof LOCAL_TOOL_RISKS)[number];
export const APPROVAL_REASON_CODES = [
  "auto-review",
  "computer-authorization",
  "computer-foreground",
  "analysis-unavailable",
  "inline-code",
  "outside-workspace",
  "unverified-identity",
  "invalid-workspace",
  "sandbox-unavailable",
  "provider-safety",
  "network",
  "critical",
  "sensitive",
] as const;
export type LocalToolRiskResult = {
  risk: LocalToolRisk;
  rememberable: boolean;
  reason?: string;
  reasonCode?: (typeof APPROVAL_REASON_CODES)[number];
  workspacePath?: string;
  appName?: string;
  /** The command reaches the network while the enforced sandbox can only use
   * its fixed port set. Approval grants the tool call, not the missing
   * connection, so the card must say so before the user decides. */
  sandboxedNetwork?: boolean;
};

/** `readonly` names the request-approval tier for persisted compatibility.
 * Work still permits routine sandboxed edits/commands; Ask/Plan stay read-only. */
export const permissionTierSchema = ["readonly", "ask", "auto"] as const;
export type PermissionTier = (typeof permissionTierSchema)[number];

export function isReadOnlyMode(mode: InteractionMode): boolean {
  return mode === "ask" || mode === "plan";
}

export function autoApprovesMutations(tools: readonly string[]): boolean {
  return tools.some((tool) => ["write", "edit", "bash"].includes(tool));
}

export function permissionTier(input: {
  mode: InteractionMode;
  tools: readonly string[];
  localExecutionAccepted?: boolean;
}): PermissionTier {
  if (isReadOnlyMode(input.mode)) return "readonly";
  if (!autoApprovesMutations(input.tools)) return "readonly";
  return input.localExecutionAccepted === true ? "auto" : "ask";
}

/** Existing explicit grants must not silently defeat a lower selected tier. */
export function permissionTierReduced(
  before: { tools: readonly string[]; localExecutionAccepted?: boolean },
  after: { tools: readonly string[]; localExecutionAccepted?: boolean },
): boolean {
  const rank: Record<PermissionTier, number> = { readonly: 0, ask: 1, auto: 2 };
  return rank[permissionTier({ mode: "agent", ...after })] < rank[permissionTier({ mode: "agent", ...before })];
}

export const COMPUTER_USE_AUTH_CHOICES = [
  {
    id: "allow_persist",
    label: "始终允许此网站",
    labelKey: "computerUse.allowPersist",
  },
  { id: "allow_run", label: "仅本次任务", labelKey: "computerUse.allowRun" },
  { id: "deny", label: "拒绝", labelKey: "approval.deny" },
] as const;

export const PERMISSION_TIER_LABEL: Record<PermissionTier, string> = {
  readonly: "请求批准",
  ask: "代我批准",
  auto: "完全访问权限",
};

export const PERMISSION_TIER_DETAIL: Record<PermissionTier, string> = {
  readonly: "自动执行工作区内的普通编辑和命令；新增网络或外部修改范围时请求批准，同范围授权可复用。",
  ask: "在相同沙箱内自动工作；额外操作交由当前模型独立审核，不明确时请求批准。审核使用当前模型连接。",
  auto: "以当前用户权限访问文件和网络，不使用应用层审批或平台沙箱；系统本身的权限限制仍然有效。",
};

export const READ_TOOL_SET = ["read", "ls", "find", "grep"] as const;
export const LOCAL_TOOL_SET = [
  "read",
  "ls",
  "find",
  "grep",
  "write",
  "edit",
  "bash",
] as const;

/** Persist the tier signal; runtime Work keeps write tools registered for
 * routine workspace work and scoped approvals in either sandboxed tier. */
export function toolsForPermissionTier(
  tier: PermissionTier,
  current: readonly string[],
): string[] {
  if (tier === "auto" || tier === "ask") return [...LOCAL_TOOL_SET];
  if (tier === "readonly") return [...READ_TOOL_SET];
  return [...current];
}

export function formatSessionStatus(input: {
  model: string | null;
  mode: InteractionMode;
  tier: PermissionTier;
  branch: string | null;
  dirty: boolean;
  compaction: boolean;
}): string {
  const modeLabel =
    input.mode === "plan" ? "Plan" : input.mode === "ask" ? "Ask" : "Agent";
  const git = input.branch
    ? `${input.branch}${input.dirty ? "（有未提交改动）" : ""}`
    : "未跟踪";
  return [
    `模型：${input.model ?? "未选择"}`,
    `模式：${modeLabel}`,
    `权限档：${PERMISSION_TIER_LABEL[input.tier]}（工具审批与平台沙箱分开）`,
    `分支：${git}`,
    `自动压缩：${input.compaction ? "开" : "关"}`,
  ].join("\n");
}
