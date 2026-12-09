import type { ToolCard } from "../../shared/agent";
import type { LocalToolRiskResult } from "../../shared/permissions";
import { classifyLocalTool } from "./approval-policy";

/** Session code consent covers eval and validated workspace commands/mutations.
 * Main validates Shell targets before granting or consuming this consent.
 * Session consent stays in memory. Confirmed folder trust is supplied afresh
 * by Main; both require a live boundary on every reuse. Website/business
 * consent remains independently enforced. */
export class SessionEvalApprovals {
  private readonly sessions = new Set<string>();
  constructor(
    private readonly hasBoundary: (sessionId: string) => boolean,
    private readonly hasAutomaticBoundary = hasBoundary,
  ) {}

  decision(
    sessionId: string,
    tool: ToolCard,
    context: { providerSafety?: boolean },
  ): LocalToolRiskResult {
    const risk = classifyLocalTool(tool, context);
    return risk.reasonCode === "inline-code" && this.hasBoundary(sessionId)
      ? { risk: "ordinary-mutation", rememberable: true }
      : risk;
  }

  remember(
    sessionId: string,
    tool: ToolCard,
    scope: "session" | "workspace",
    context: { providerSafety?: boolean },
  ): void {
    if (
      scope !== "session" ||
      !this.decision(sessionId, tool, context).rememberable
    )
      throw new Error("代码执行仅支持在已验证隔离的当前会话内记住授权。");
    this.sessions.add(sessionId);
  }

  has(
    sessionId: string,
    tool: ToolCard,
    automatic: boolean,
    context: { providerSafety?: boolean },
    trustedWorkspace = false,
  ): boolean {
    return (
      this.decision(sessionId, tool, context).rememberable &&
      (trustedWorkspace || (automatic && this.hasAutomaticBoundary(sessionId)) || this.hasSession(sessionId))
    );
  }

  hasSession(sessionId: string): boolean {
    return this.sessions.has(sessionId) && this.hasBoundary(sessionId);
  }

  rememberShell(sessionId: string): boolean {
    if (!this.hasBoundary(sessionId)) return false;
    this.sessions.add(sessionId);
    return true;
  }

  clear(sessionId: string): void {
    this.sessions.delete(sessionId);
  }
}
