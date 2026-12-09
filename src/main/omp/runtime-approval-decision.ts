import type { AgentState, ToolCard } from "../../shared/agent";
import { createHash } from "node:crypto";
import { splitReviewReason } from "../../shared/approval-reason";
import type { BosagentRuntimeEvent } from "../../transport/omp-event-projector";
import type { BrowserService } from "../computer-use/service";
import type { OmpDesktopProjection } from "./desktop-projection";
import { evalPreludeApprovalRisk, nativeApprovalTool } from "./tool-approval";
import type { ApprovalReviewOutcome } from "./approval-review-model";
import type { LocalToolRiskResult } from "../../shared/permissions";
import { scopedFileReviewTool } from "./scoped-file-review";
import type { ScopedWriteReviewReceipts } from "./scoped-write-review-receipts";
import { isScheduledReadQueryRequest } from "../../shared/scheduled-read-query";

/** Main resolves built-in permission, scoped consent and Computer Use together. */
export async function decideRuntimeApproval({ event, before, childApprovalTools,
  runtimeDesktopProjection, runtimeBrowser, canRespond, review, processGeneration, writeReceipts }: {
  event: BosagentRuntimeEvent;
  before: AgentState;
  childApprovalTools: ReadonlyMap<string, ToolCard>;
  runtimeDesktopProjection?: Pick<OmpDesktopProjection, "toolApprovalDecision" | "isFullAccess" | "hasToolApproval" | "agentPermissionTier">;
  runtimeBrowser?: Pick<BrowserService, "classifyComputer">;
  /** Trusted OMP process identity, when the event carries one. */
  processGeneration?: string;
  writeReceipts?: ScopedWriteReviewReceipts;
  canRespond: boolean;
  review?: {
    run(tool: ToolCard, runId: string, workspacePath?: string): Promise<ApprovalReviewOutcome>;
    current(): AgentState; active(): boolean; stop(): Promise<void>;
    userMessages?(): readonly string[];
    observe?(phase: "review_started" | "review_completed", decision: "requested" | "auto_approved" | "auto_rejected", failed?: boolean): void;
  };
}) {
  const preludeRisk = evalPreludeApprovalRisk(event);
  if (preludeRisk)
    return { auto: false, toolRisk: preludeRisk, computerGrant: undefined, rejectWithoutPrompt: false, computerBusy: false,
      stale: false, reviewed: false, reviewNotice: undefined, validateReview: undefined, rememberReviewedWrite: undefined };
  const tool =
    event.type === "runtime.ui-request" &&
    event.providerSafety === false &&
    event.method === "select" &&
    event.options?.join("|") === "Approve|Deny" &&
    // Chat runs Ask; generate_image still needs the same auto path.
    (before.mode === "agent" || before.mode === "ask") &&
    before.busy
      ? (childApprovalTools.get(
          event.sessionId + "/" + event.requestId,
        ) ??
        before.tools.find(
          (tool) =>
            tool.id === event.toolCallId &&
            tool.name === event.toolName &&
            tool.status === "running",
        ) ??
        nativeApprovalTool(event))
      : undefined;
  let toolRisk: LocalToolRiskResult | null | undefined = tool
    ? await runtimeDesktopProjection?.toolApprovalDecision(event.sessionId, tool, {
        providerSafety:
          event.type === "runtime.ui-request"
            ? event.providerSafety
            : undefined,
      })
    : null;
  const isApprovalRequest =
    event.type === "runtime.ui-request" &&
    event.method === "select" &&
    event.options?.includes("Deny") === true &&
    event.options?.includes("Approve") === true;
  const fullAccess =
    isApprovalRequest &&
    canRespond &&
    (await runtimeDesktopProjection
      ?.isFullAccess(event.sessionId)
      .catch(() => false));
  let computerParams: unknown = null;
  if (tool?.name === "computer") {
    try {
      computerParams = JSON.parse(tool.args);
    } catch {
      computerParams = null;
    }
  }
  const computerGrant =
    computerParams !== null && runtimeBrowser
      ? await runtimeBrowser
          .classifyComputer(event.sessionId, computerParams, processGeneration)
          .catch(() => null)
      : null;
  if (computerGrant?.kind === "foreground")
    toolRisk = { risk: "sensitive", rememberable: false, reasonCode: "computer-foreground", reason: computerGrant.message };
  let auto = Boolean(
    canRespond &&
      (fullAccess ||
        (tool &&
          (toolRisk?.risk === "read-only" ||
            (await runtimeDesktopProjection
              ?.hasToolApproval(event.sessionId, tool, {
                providerSafety:
                  event.type === "runtime.ui-request"
                    ? event.providerSafety
                    : undefined,
              })
              .catch(() => false))))),
  );
  // Extra sandbox access always requires an explicit decision for this call.
  if (tool && ["run_scoped_command", "scoped_file_write"].includes(tool.name)) auto = false;
  const scheduledQuery = event.type === "runtime.ui-request" &&
    isScheduledReadQueryRequest(event.toolName ?? "", event.approvalArgs ?? tool?.args);
  if (scheduledQuery) {
    auto = false;
    toolRisk = { risk: "critical", reasonCode: "critical", rememberable: false, reason: "recurring external tool access" };
  }
  if (tool?.name === "computer" && computerGrant?.kind !== "allow")
    auto = false;
  let rejectWithoutPrompt =
    tool?.name === "computer" && computerGrant?.kind === "reject";
  const computerBusy = Boolean(rejectWithoutPrompt && computerGrant &&
    "reasonCode" in computerGrant && computerGrant.reasonCode === "computer_busy");
  if (rejectWithoutPrompt) auto = Boolean(canRespond);
  if (
    computerGrant?.kind === "allow" &&
    event.type === "runtime.ui-request" &&
    event.providerSafety !== true
  )
    auto = Boolean(canRespond);
  let stale = false, reviewed = false;
  let reviewReason: string | undefined, blockedByReview = false;
  let validateReview: (() => Promise<boolean>) | undefined;
  const scopedCommand = tool?.name === "run_scoped_command";
  const scopedFile = tool?.name === "scoped_file_write";
  const reviewTool = scopedFile && tool ? scopedFileReviewTool(tool, before.tools, toolRisk?.workspacePath) : tool;
  const identity = (scopedFile || tool?.name === "write") && before.runId && processGeneration && review?.userMessages ? {
    sessionId: event.sessionId, runId: before.runId, generation: before.generation,
    processGeneration, userContext: createHash("sha256").update(JSON.stringify(review.userMessages())).digest("hex"),
  } : undefined;
  let rememberReviewedWrite: (() => void) | undefined;
  const eligible = reviewTool && ["bash", "eval", "write", "edit", "mcp", "run_scoped_command", "scoped_file_write",
    "create_scheduled_task", "manage_scheduled_tasks", "install_skill", "create_mcp_server", "rename_project_folder"].includes(reviewTool.name) || reviewTool?.name.startsWith("mcp__");
  if (!auto && !scheduledQuery && canRespond && review && eligible && tool && before.mode === "agent" && before.runId &&
      !(scopedCommand || scopedFile || tool.name === "write" || tool.name === "bash" ? ["invalid-workspace", "sandbox-unavailable", "provider-safety"] :
        ["outside-workspace", "invalid-workspace", "sandbox-unavailable", "provider-safety"]).includes(toolRisk?.reasonCode ?? "") &&
      await runtimeDesktopProjection?.agentPermissionTier(event.sessionId) === "ask") {
    const stillCurrent = async () => {
      const now = review.current();
      return review.active() && now.busy && now.generation === before.generation && now.runId === before.runId &&
        await runtimeDesktopProjection?.agentPermissionTier(event.sessionId) === "ask";
    };
    const userContext = review.userMessages ? JSON.stringify(review.userMessages()) : undefined;
    const originalWriteId = scopedFile && identity && toolRisk?.workspacePath
      ? writeReceipts?.consume(identity, tool, before.tools, toolRisk.workspacePath) : null;
    if (originalWriteId) {
      const expected = reviewTool?.args;
      auto = true;
      reviewed = true;
      validateReview = async () => await stillCurrent() && userContext === JSON.stringify(review.userMessages?.()) &&
        review.current().tools.some(item => item.id === originalWriteId && item.name === "write" && item.status === "running") &&
        scopedFileReviewTool(tool, review.current().tools, toolRisk?.workspacePath)?.args === expected;
      return { auto, toolRisk, computerGrant, rejectWithoutPrompt, computerBusy, stale, reviewed, reviewNotice: undefined, validateReview, rememberReviewedWrite };
    }
    review.observe?.("review_started", "requested");
    try {
      const result = await review.run(reviewTool!, before.runId, toolRisk?.workspacePath);
      stale = !(await stillCurrent());
      if (!stale) {
        reviewReason = result.decision === "allow" ? undefined : result.reason;
        blockedByReview = result.decision === "deny";
        reviewed = result.decision !== "ask";
        auto = reviewed;
        rejectWithoutPrompt = result.decision === "deny";
        validateReview = async () => await stillCurrent() &&
          (userContext === undefined || userContext === JSON.stringify(review.userMessages?.())) &&
          (!scopedFile || scopedFileReviewTool(tool, review.current().tools, toolRisk?.workspacePath)?.args === reviewTool?.args);
        if (result.decision === "allow" && tool.name === "write" && toolRisk?.reasonCode === "outside-workspace" && identity && toolRisk.workspacePath) {
          const cwd = toolRisk.workspacePath;
          rememberReviewedWrite = () => writeReceipts?.record(identity, tool, cwd);
        }
        toolRisk = { risk: toolRisk?.risk ?? "sensitive", rememberable: result.decision === "ask" && toolRisk?.rememberable === true,
          reasonCode: "auto-review", reason: result.reason, workspacePath: toolRisk?.workspacePath };
        review.observe?.("review_completed", result.decision === "allow" ? "auto_approved" : result.decision === "deny" ? "auto_rejected" : "requested");
        if (result.stop) { await review.stop(); stale = true; auto = false; }
      }
    } catch {
      stale = !(await stillCurrent());
      if (!stale) {
        toolRisk = { risk: toolRisk?.risk ?? "sensitive", rememberable: toolRisk?.rememberable === true,
          reasonCode: "auto-review",
          workspacePath: toolRisk?.workspacePath };
      }
      review.observe?.("review_completed", "requested", true);
    }
  }
  // Only a review that actually blocked the action earns its own line in the
  // transcript. A deferred decision is already explained on the approval card,
  // so repeating it as a hint contradicted the card the user was answering.
  const reviewNotice = !stale && blockedByReview && reviewReason
    ? `自动审核已阻止本次操作：${splitReviewReason(reviewReason).head}`
    : undefined;
  return { auto, toolRisk, computerGrant, rejectWithoutPrompt, computerBusy, stale, reviewed, reviewNotice, validateReview, rememberReviewedWrite };
}
