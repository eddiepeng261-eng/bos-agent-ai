import type { ToolCard } from "../../shared/agent.js";
import { ComputerUseError } from "../../shared/computer-use.js";
import type { BrowserService } from "../computer-use/service.js";
import { cuaErrorMessage } from "../computer-use/cua-driver-errors.js";
import type { ApprovalDiagnostics } from "../diagnostics/approval-observer.js";
import type { OmpAgentProjection } from "./agent-adapter.js";
import type { OmpDesktopProjection } from "./desktop-projection.js";
import type { OmpSessionHost } from "./session-host.js";
import { isApprovalPreparationError, OMP_COMPUTER_BUSY_DENIAL } from "./ui-requests.js";

interface Dependencies {
  browser: () =>
    | (Pick<BrowserService, "classifyComputer" | "executeUi"> & {
        approvals: Pick<BrowserService["approvals"], "has" | "respond">;
      })
    | undefined;
  desktopAgentProjection: Pick<
    OmpAgentProjection,
    | "responseTarget"
    | "state"
    | "pendingUiRequest"
    | "surfaceApproval"
    | "rememberableTool"
    | "acknowledgeResponse"
    | "notice"
  >;
  desktopProjection: Pick<
    OmpDesktopProjection,
    "captureBeforeApproval" | "rememberToolApproval" | "hasToolApproval"
  >;
  getOmpSessionHost: () => Promise<Pick<OmpSessionHost, "respondUiRequest">>;
  childApprovalTools: Map<string, ToolCard>;
  approvalDiagnostics: ApprovalDiagnostics;
  workspaceChanged: (sessionId: string) => void;
  approveComputerForeground?: (sessionId: string, processGeneration: string, toolCallId: string, input: unknown) => void;
}

/** Main owns approval completion; Renderer consumes the existing Agent projection. */
export function createDesktopApprovalResponder({
  browser,
  desktopAgentProjection,
  desktopProjection,
  getOmpSessionHost,
  childApprovalTools,
  approvalDiagnostics,
  workspaceChanged,
  approveComputerForeground,
}: Dependencies) {
  const approvalOperations = new Map<string, Promise<void>>();
  const respond = (
    sessionId: string,
    id: string,
    generation: number,
    value: string | boolean | null,
    source: "manual" | "automatic" | "remembered" | "reviewed" = "manual",
    otherText?: string,
    validateReview?: () => Promise<boolean>,
    computerBusy = false,
  ): Promise<void> => {
    if (approvalOperations.has(id))
      return Promise.reject(new Error("审批请求正在处理。"));
    let grantCommitted = false;
    const operation = (async () => {
      if (browser()?.approvals.has(id)) {
        await browser()!.approvals.respond(sessionId, id, generation, value);
        return;
      }
      const target = desktopAgentProjection.responseTarget(
        sessionId,
        id,
        generation,
        value,
        otherText,
      );
      if ("intermediate" in target) return;
      if (otherText !== undefined && target.method !== "ask" && (source !== "manual" || target.method !== "select" ||
          !("value" in target) || target.value !== "Other (type your own)" || "approvalScope" in target))
        throw new Error("OMP Other response does not match the pending request");
      const childTool = childApprovalTools.get(
        target.sessionId + "/" + target.requestId,
      );
      const approved =
        !("cancelled" in target) &&
        (target.method === "confirm"
          ? target.confirmed
          : target.method !== "ask" && target.value === "Approve");
      const diagnostic = approvalDiagnostics.get(
        target.sessionId,
        target.requestId,
        target.processGeneration,
      );
      const decision =
        source !== "manual"
          ? approved
            ? "auto_approved"
            : "auto_rejected"
          : approved
            ? "manual_approved"
            : "manual_rejected";
      const pendingComputer = desktopAgentProjection.pendingUiRequest(sessionId, id);
      const busyDenial = computerBusy && source === "automatic" && pendingComputer?.toolName === "computer" &&
        target.method === "select" && "value" in target && target.value === "Deny";
      const reasonCode = busyDenial ? "computer_busy" : undefined;
      approvalDiagnostics.emit(diagnostic, decision, "classified", "succeeded", reasonCode);
      const complete = () => {
        desktopAgentProjection.acknowledgeResponse(id, approved);
        childApprovalTools.delete(target.sessionId + "/" + target.requestId);
        approvalDiagnostics.done(
          target.sessionId,
          target.requestId,
          target.processGeneration,
        );
      };
      try {
        const rememberedTool = approved
          ? (childTool ??
            desktopAgentProjection.rememberableTool(sessionId, id, generation))
          : null;
        const approvalScope =
          "approvalScope" in target ? target.approvalScope : undefined;
        const state = desktopAgentProjection.state(sessionId);
        const requestsComputerAuthorization =
          pendingComputer?.toolName === "computer" &&
          pendingComputer.approvalPolicy?.reasonCode ===
            "computer-authorization";
        if (requestsComputerAuthorization && browser())
          await browser()!.executeUi({
            action: "setDesktopEnabled",
            enabled: approved,
          });
        if (approved) {
          if (!state.runId)
            throw new Error("Approval no longer belongs to an active turn");
          const toolId = pendingComputer?.toolCallId;
          await desktopProjection.captureBeforeApproval(
            sessionId,
            state.runId,
            childTool
              ? [childTool]
              : toolId
                ? state.tools.filter((tool) => tool.id === toolId)
                : state.tools,
          );
          if (
            pendingComputer?.toolName === "computer" &&
            pendingComputer.toolArgs &&
            browser()
          ) {
            if (pendingComputer.approvalPolicy?.reasonCode === "computer-foreground") {
              if (source !== "manual" || !approveComputerForeground || !target.processGeneration || !pendingComputer.toolCallId)
                throw new ComputerUseError("CANCELLED", "前台操作需要当前窗口的人工批准。");
              approveComputerForeground(sessionId, target.processGeneration, pendingComputer.toolCallId, JSON.parse(pendingComputer.toolArgs));
            }
            const grant = await browser()!.classifyComputer(
              sessionId,
              JSON.parse(pendingComputer.toolArgs),
            );
            if (grant.kind !== "allow")
              throw new ComputerUseError(
                "CANCELLED",
                grant.message ?? "电脑控制请求未获允许。",
              );
          }
          if (
            rememberedTool &&
            rememberedTool.name !== "computer" &&
            (approvalScope === "session" || approvalScope === "workspace")
          ) {
            await desktopProjection.rememberToolApproval(
              sessionId,
              rememberedTool,
              approvalScope,
            );
            grantCommitted = true;
            approvalDiagnostics.emit(
              diagnostic,
              decision,
              "grant_committed",
              "succeeded",
            );
            workspaceChanged(sessionId);
          }
        }
        const host = await getOmpSessionHost();
        if (source === "reviewed" && (!validateReview || !(await validateReview())))
          throw new Error("自动审核已失效，请重新检查当前操作。");
        // Trust or the live execution boundary can disappear during capture.
        if (source === "remembered" || (source === "automatic" && rememberedTool?.name === "eval")) {
          const tool =
            childTool ??
            desktopAgentProjection.rememberableTool(sessionId, id, generation);
          if (
            !tool ||
            !(await desktopProjection.hasToolApproval(sessionId, tool, {
              providerSafety: false,
            }))
          ) {
            approvalDiagnostics.emit(
              diagnostic,
              "revoked",
              "classified",
              "succeeded",
            );
            desktopAgentProjection.surfaceApproval(id);
            return;
          }
        }
        await host.respondUiRequest(
          target.sessionId,
          target.requestId,
          "cancelled" in target
            ? {
                type: "extension_ui_response",
                id: target.requestId,
                cancelled: true,
              }
            : target.method === "ask"
              ? {
                  type: "extension_ui_response",
                  id: target.requestId,
                  answers: target.answers,
                }
              : target.method === "confirm"
                ? {
                    type: "extension_ui_response",
                    id: target.requestId,
                    confirmed: target.confirmed,
                  }
                : {
                    type: "extension_ui_response",
                    id: target.requestId,
                    value: busyDenial ? OMP_COMPUTER_BUSY_DENIAL : target.value,
                  },
          target.method === "ask" ? undefined : otherText,
        );
        approvalDiagnostics.emit(
          diagnostic,
          decision,
          "response_sent",
          "succeeded",
          reasonCode,
        );
        if (busyDenial) desktopAgentProjection.notice(sessionId, {
          kind: "computer_busy", message: cuaErrorMessage("COMPUTER_BUSY"),
        });
        complete();
      } catch (error) {
        // A host preparation failure is a distinct outcome: the call was never
        // executable, so the record carries a reason instead of a bare failure.
        approvalDiagnostics.emit(diagnostic, decision, "failed", "failed",
          isApprovalPreparationError(error) ? "preparation_failed" : undefined);
        if (isApprovalPreparationError(error) && pendingComputer?.toolName !== "computer") {
          // The native request was already cancelled by OmpUiRequests. Retire the
          // visible card here so the user is not left with an unclickable approval.
          desktopAgentProjection.acknowledgeResponse(id, false);
          childApprovalTools.delete(target.sessionId + "/" + target.requestId);
          approvalDiagnostics.done(target.sessionId, target.requestId, target.processGeneration);
          desktopAgentProjection.notice(sessionId, error.message);
        }
        if (pendingComputer?.toolName === "computer") {
          // End this request only after OMP accepts cancellation. Never leave a
          // failed preparation as an endlessly clickable Allow card.
          await (
            await getOmpSessionHost()
          ).respondUiRequest(target.sessionId, target.requestId, {
            type: "extension_ui_response",
            id: target.requestId,
            cancelled: true,
          });
          desktopAgentProjection.acknowledgeResponse(id, false);
          childApprovalTools.delete(target.sessionId + "/" + target.requestId);
          approvalDiagnostics.emit(
            diagnostic,
            "revoked",
            "response_sent",
            "succeeded",
          );
          approvalDiagnostics.done(
            target.sessionId,
            target.requestId,
            target.processGeneration,
          );
          desktopAgentProjection.notice(
            sessionId,
            error instanceof ComputerUseError
              ? error.message
              : "电脑执行端准备失败，本次操作已结束。请重新发起电脑操作。",
          );
        }
        throw error;
      }
    })();
    approvalOperations.set(id, operation);
    void operation
      .finally(() => approvalOperations.delete(id))
      .catch(() => undefined);
    return operation.then(async () => {
      if (!grantCommitted || source !== "manual") return;
      // Requests can arrive together before the user grants a scope. Recheck
      // each existing request through the same Main policy and response path;
      // never infer permission from the visible title or command similarity.
      for (const request of desktopAgentProjection.state(sessionId).ui) {
        if (
          request.generation !== generation ||
          approvalOperations.has(request.id) ||
          !request.choices?.some((choice) => choice.id === "allow-session")
        )
          continue;
        try {
          const target = desktopAgentProjection.responseTarget(
            sessionId,
            request.id,
            generation,
            "allow-once",
          );
          const tool =
            childApprovalTools.get(target.sessionId + "/" + target.requestId) ??
            desktopAgentProjection.rememberableTool(
              sessionId,
              request.id,
              generation,
            );
          if (
            !tool ||
            !(await desktopProjection.hasToolApproval(sessionId, tool, {
              providerSafety: false,
            }))
          )
            continue;
          await respond(
            sessionId,
            request.id,
            generation,
            "allow-once",
            "remembered",
          );
        } catch {
          // Keep failed or cancelled requests in their real state. The granted
          // request already completed; do not make a second approval retry it.
          desktopAgentProjection.notice(
            sessionId,
            "部分待审批操作未能自动继续，请检查对应请求。",
          );
        }
      }
    });
  };
  return respond;
}
