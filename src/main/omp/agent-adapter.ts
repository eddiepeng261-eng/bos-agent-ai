import { appendNotice, clearTurnNotices, failedStartupState, finishThinking, hasVisibleTurnParts, nextTurnError, startupFailureReason as failureReason, startupTerminalState } from "./agent-turn-state";
import { approvalPresentation } from "./approval-presentation";
import { MEMORY_RECALL_NOTICE } from "../../shared/global-memory";
import { concurrentSessionLimit, replyErrorsZh } from "../../shared/locales/reply-errors.js";
import { projectRuntimeTool } from "./runtime-tool-projection.js";
import { updateAdmission } from "../updates/admission";
import { ConfigurationBlockedError, conversationBlockers } from "./conversation-blockers";
import { beginConversationStartup, failPromptAdmission, finishCapacityReply, finishUnavailableModel, promptPreview } from "./conversation-startup";
import { sameTurnParts, sameVisibleTurnParts } from "./turn-part-comparison.js";
import { assertPendingUiResponse, isApprovalScopeChoice, toolApprovalTarget, type OmpUiTarget } from "./ui-response-target";
export type { OmpUiTarget } from "./ui-response-target";
import { answerAsk, askPresentation, initialAskProgress, type AskProgress } from "./ask-interaction";
import { type AskQuestion } from "../../shared/ask";
import type { ConversationCommand, OmpConversationOptions } from "./conversation-contract.js";
import { assertSteerTarget, dispatchSteer, queuedSteerRejection, recordQueueEvent, steerRunChanged } from "./conversation-steer.js";
import type { AgentNotificationObservation } from "../notifications/service";
import { startScheduledPrompt, type ScheduledPromptOrigin } from "./start-scheduled-prompt";
import { ScheduledReplyCapture } from "./scheduled-reply";
import { scheduledReportPrompt } from "../scheduled-run-report";
import type { BrowserRunIdentity } from "../computer-use/identity.js";
import { randomUUID } from "node:crypto";
import { isRecord } from "../../shared/omp-protocol.js";
import {
  agentStateSchema,
  initialAgentState,
  type AgentCommand,
  type AgentState,
  type InteractionMode,
  type TurnPart,
  type UiRequest,
  uiRequestSchema,
} from "../../shared/agent.js";
import type { OmpPermissionProfile } from "../../shared/omp-events.js";
import { OmpRpcRejectedError } from "../../transport/omp-rpc-client.js";
import type { BosagentRuntimeEvent } from "../../transport/omp-event-projector.js";
import type { FileAttachment, FolderAttachment } from "../../shared/attachments.js";
import { parsePlanDraft } from "../../shared/plan.js";
import type { ApprovalScope, LocalToolRiskResult } from "../../shared/permissions.js";
import { classifyLocalTool } from "./approval-policy.js";
import { isGenerateImageToolCard } from "../../shared/generated-image.js";
import { settleToolCards } from "./tool-lifecycle.js";
import {
  applyApprovalToolResolution,
  describeNativeApproval,
  evalPreludeApprovalRisk,
  isTransientApprovalTool,
  nativeApprovalTool,
  toolApprovalChoices,
  unverifiedNativeApprovalTool,
} from "./tool-approval.js";
import {
  ensureUserFacingError,
  UserFacingError,
  parseUserFacingError,
} from "../../shared/user-error.js";
import type { DiagnosticsFields, DiagnosticsScope } from "../../shared/diagnostics.js";
import { diagnosticsReference, diagnosticsOperationReference, diagnosticsCommandReference, diagnosticsRunReference, diagnosticsMessageReference, diagnosticsSessionReference } from "../diagnostics/omp-adapter.js";
import type { OmpProcessObservation } from "./process-manager.js";


export function permissionProfileForMode(
  mode: InteractionMode,
): OmpPermissionProfile {
  return mode === "agent" ? "default" : mode;
}

type PendingResponse = {
  automatic?: boolean;
  sessionId: string;
  requestId: string;
  readonly processGeneration?: string;
  method: "confirm" | "select" | "input" | "editor" | "ask";
  questions?: AskQuestion[];
  ask?: AskProgress;
  generation: number;
  options: string[];
  confirmation: boolean;
  toolCallId?: string;
  toolName?: string;
  toolArgs?: string;
  transientToolApproval?: boolean;
  providerSafety?: boolean;
  rememberableTool?: boolean;
  approvalScope?: ApprovalScope;
  approvalPolicy?: LocalToolRiskResult;
};
/** Main-owned projection of OMP events into the unchanged AgentState UI contract. */
export class OmpAgentProjection {
  readonly scheduledReplies = new ScheduledReplyCapture();
  private readonly states = new Map<string, AgentState>();
  private readonly pending = new Map<string, PendingResponse>();
  private readonly messages = new Map<string, Map<string, TurnPart[]>>();
  private readonly assistantMessageBoundaries = new Map<
    string,
    Map<string, number>
  >();
  /**
   * OMP may emit agent_end before the asynchronous assistant message_end.
   * Keep the open message identity across that boundary so the late end does
   * not become a second visible assistant turn.
   */
  private readonly activeAssistantMessages = new Map<string, string>();
  private readonly lateAssistantMessages = new Map<
    string,
    Array<{ messageId: string; boundary: number }>
  >();
  private readonly completedAssistantMessages = new Map<
    string,
    Array<{ messageId: string; parts: TurnPart[]; boundary: number }>
  >();
  /** Number of user-turn boundaries observed in the current native activity. */
  private readonly assistantTurnBoundaries = new Map<string, number>();
  /** User message ids whose start/update frames have not ended yet. */
  private readonly openUserMessages = new Map<string, string>();
  /** Text for the currently open user message, used to reconcile an
   * interleaved replay before its first terminal frame arrives. */
  private readonly openUserMessageTexts = new Map<string, string>();
  /** User turns whose terminal frame was already observed this run. */
  private readonly completedUserMessages = new Map<
    string,
    Array<{
      messageId: string;
      text: string;
    }>
  >();
  /** After Stop, runtime frames already in flight belong to the old run. */
  private readonly awaitingFreshActivity = new Set<string>();
  private nextProjectionQueueOrder = 0;
  private readonly queues = new Map<
    string,
    Array<{
      id: string;
      kind: "steer" | "followUp";
      text: string;
      message: string;
      deferred?: boolean;
      dispatching?: boolean;
      order: number;
      attachments: FileAttachment[];
      folders: FolderAttachment[];
    }>
  >();

  private readonly observers = new Set<(state: AgentState) => void>();
  constructor(
    private readonly notify: (state: AgentState) => void = () => undefined,
  ) {}

  subscribe(observer: (state: AgentState) => void): () => void {
    this.observers.add(observer);
    return () => this.observers.delete(observer);
  }

  private rememberLateAssistantMessage(
    sessionId: string,
    messageId: string,
    boundary = this.assistantTurnBoundaries.get(sessionId) ?? 0,
  ): void {
    const late = this.lateAssistantMessages.get(sessionId) ?? [];
    if (late.some((item) => item.messageId === messageId)) return;
    late.push({ messageId, boundary });
    this.lateAssistantMessages.set(sessionId, late);
  }

  private rememberCompletedAssistantMessage(
    sessionId: string,
    message: { messageId: string; parts: TurnPart[]; boundary: number },
  ): void {
    const completed = this.completedAssistantMessages.get(sessionId) ?? [];
    const duplicate = completed.some(
      (candidate) =>
        candidate.boundary === message.boundary &&
        sameTurnParts(candidate.parts, message.parts),
    );
    if (!duplicate) completed.push(message);
    // A single native activity can contain many tool/result messages, but the
    // cache only exists to reconcile late terminal frames. Keep it bounded.
    if (completed.length > 64) completed.splice(0, completed.length - 64);
    this.completedAssistantMessages.set(sessionId, completed);
  }

  private readonly notificationObservers = new Set<
    (value: AgentNotificationObservation) => void
  >();
  subscribeNotificationObservations(
    observer: (value: AgentNotificationObservation) => void,
  ): () => void {
    this.notificationObservers.add(observer);
    return () => this.notificationObservers.delete(observer);
  }
  private observeNotification(value: AgentNotificationObservation): void {
    value = { ...value, state: approvalPresentation(value.state, this.pending) };
    for (const observer of this.notificationObservers) {
      try {
        observer(value);
      } catch {
        /* Notification failures cannot affect execution. */
      }
  }
  }
  private emit(
    state: AgentState,
    meta: Partial<Omit<AgentNotificationObservation, "state">> = {},
  ): void {
    this.observeNotification({
      state,
      source: "interaction",
      published: true,
      ...meta,
    });
    this.publishState(state);
  }

  private publishState(state: AgentState): void {
    state = approvalPresentation(state, this.pending);
    this.notify(state);
    for (const observer of this.observers) observer(state);
  }

  private settle(sessionId: string, state: AgentState): AgentState {
    let next = finishThinking(state);
    const transientIds = new Set([...this.pending.values()].flatMap(request =>
      request.sessionId === sessionId && request.transientToolApproval && request.toolCallId
        ? [request.toolCallId] : []));
    this.queues.set(
      sessionId,
      (this.queues.get(sessionId) ?? []).filter((item) => item.deferred),
    );
    for (const [id, request] of this.pending)
      if (request.sessionId === sessionId) this.pending.delete(id);
    next = {
      ...next,
      status: next.error
        ? "failed"
        : next.status === "stopped"
          ? "stopped"
          : "settled",
      busy: false,
      ui: [],
      tools: settleToolCards(next.tools.filter(tool => !transientIds.has(tool.id))),
      steering: [],
      followUp: (this.queues.get(sessionId) ?? []).map((item) => item.text),
      queuedMessages: this.queuedMessages(sessionId),
      inFlightToolCallIds: [],
      runId: null,
      runStartedAt: null,
    };
    if (next.mode === "plan" && next.status === "settled" && next.text.trim())
      next = { ...next, planDraft: parsePlanDraft(next.text) };
    return next;
  }

  private current(sessionId: string): AgentState {
    return this.states.get(sessionId) ?? { ...initialAgentState(), sessionId };
  }

  state(sessionId: string): AgentState {
    return approvalPresentation(this.current(sessionId), this.pending);
  }

  pendingUiRequest(sessionId: string, id: string): UiRequest | undefined {
    return this.current(sessionId).ui.find(request => request.id === id);
  }

  surfaceApproval(id: string): void {
    const request = this.pending.get(id);
    if (!request?.automatic) return;
    const state = this.current(request.sessionId);
    if (!state.busy || state.generation !== request.generation) return;
    request.automatic = false;
    const next = { ...state, sequence: state.sequence + 1 };
    this.states.set(request.sessionId, next);
    this.emit(next);
  }

  seedSubagentState(state: AgentState): void {
    if (!state.sessionId || this.states.has(state.sessionId)) return;
    const next = agentStateSchema.parse(state);
    this.states.set(state.sessionId, next);
    this.publishState(next);
  }

  /** Called only after the Task owner accepts a native child resume. */
  resumeSubagentState(sessionId: string): void {
    const current = this.current(sessionId);
    if (current.busy || current.status !== "stopped") return;
    this.awaitingFreshActivity.delete(sessionId);
    const boundary = this.assistantTurnBoundaries.get(sessionId) ?? 0;
    const active = this.activeAssistantMessages.get(sessionId);
    if (active) this.rememberLateAssistantMessage(sessionId, active, boundary);
    this.activeAssistantMessages.delete(sessionId);
    this.assistantTurnBoundaries.set(sessionId, boundary + 1);
    const next = agentStateSchema.parse({...current, sequence: current.sequence + 1, status: "running", busy: true, error: null, finalReplyReceived: false});
    this.states.set(sessionId, next);
    this.publishState(next);
  }

  finishSubagentState(sessionId: string, outcome: "succeeded" | "failed" | "cancelled"): void {
    const current = this.current(sessionId);
    const now = Date.now();
    const next = agentStateSchema.parse({
      ...finishThinking(current),
      sequence: current.sequence + 1,
      status: outcome === "succeeded" ? "settled" : outcome === "failed" ? "failed" : "stopped",
      busy: false,
      inFlightToolCallIds: [],
      tools: current.tools.map(tool => tool.status === "running"
        ? { ...tool, status: outcome === "succeeded" ? "done" : "error", elapsedMs: Math.max(0, now - tool.startedAt) }
        : tool),
    });
    this.states.set(sessionId, next);
    this.publishState(next);
  }

  hostUiRequest(identity: BrowserRunIdentity, raw: UiRequest): void {
    const current = this.current(identity.sessionId),
      request = uiRequestSchema.parse(raw);
    if (
      !current.busy ||
      current.mode !== "agent" ||
      current.runId !== identity.runId ||
      current.generation !== identity.generation ||
      request.generation !== identity.generation
    )
      throw new Error("Browser approval is stale");
    const next = agentStateSchema.parse({
      ...current,
      sequence: current.sequence + 1,
      status: "waiting_input",
      ui: [...current.ui, request],
    });
    this.states.set(identity.sessionId, next);
    this.emit(next);
  }
  hostUiCancel(sessionId: string, id: string): void {
    const current = this.current(sessionId);
    if (!current.ui.some((request) => request.id === id)) return;
    const ui = current.ui.filter((request) => request.id !== id);
    const next = agentStateSchema.parse({
      ...current,
      sequence: current.sequence + 1,
      ui,
      status: current.busy
        ? ui.length
          ? "waiting_input"
          : "running"
        : current.status,
    });
    this.states.set(sessionId, next);
    this.emit(next);
  }

  allStates(): Record<string, AgentState> {
    return Object.fromEntries([...this.states.keys()].map(id => [id, this.state(id)]));
  }

  /** Native history paging is unavailable while a tool approval is pending. */
  approvalUserMessages(sessionId: string): readonly string[] {
    const completed = this.completedUserMessages.get(sessionId) ?? [];
    const open = this.openUserMessageTexts.get(sessionId);
    return [...completed.map(item => item.text), ...(open ? [open] : [])].slice(-8);
  }

  begin(sessionId: string, mode: InteractionMode, model: string | null, requestId?: string, preview?: AgentState["remotePrompt"], error?: string): AgentState {
    const current = this.current(sessionId);
    if (current.busy) throw new Error("OMP session is already running");
    // begin() alone is not "fresh activity": a late runtime.message from the
    // stopped run can still be queued ahead of the new run's first start
    // frame, so the stale-frame gate stays armed until that start arrives.
    this.messages.delete(sessionId);
    this.assistantMessageBoundaries.delete(sessionId);
    this.activeAssistantMessages.delete(sessionId);
    this.lateAssistantMessages.delete(sessionId);
    this.completedAssistantMessages.delete(sessionId);
    this.assistantTurnBoundaries.delete(sessionId);
    this.openUserMessages.delete(sessionId);
    this.openUserMessageTexts.delete(sessionId);
    this.completedUserMessages.delete(sessionId);
    const startedAt = Date.now();
    const next = agentStateSchema.parse({
      ...current,
      sequence: current.sequence + 1,
      generation: current.generation + 1,
      runId: error ? null : randomUUID(),
      runStartedAt: error ? null : startedAt,
      turnStartedAt: startedAt,
      status: error ? "failed" : "starting",
      notices: clearTurnNotices(current.notices),
      busy: !error,
      admission: null,
      lastAdmissionRequestId: requestId ?? current.lastAdmissionRequestId,
      modelUnavailableRequestId: undefined,
      remotePrompt: error ? undefined : preview,
      capacityPrompt: error ? preview : undefined,
      editorText: null,
      mode,
      model,
      text: "",
      thinkingText: "",
      thinkingStartedAt: null,
      thinkingMs: 0,
      tools: [],
      turnParts: [],
      carryoverParts: current.turnParts.length || current.status === "stopped"
        ? current.turnParts
        : current.carryoverParts,
      carryoverRun: (current.turnParts.length || current.status === "stopped") && current.turnStartedAt !== null
        ? { generation: current.generation, startedAt: current.turnStartedAt, endedAt: startedAt, ...(current.status === "stopped" ? { stopped: true } : {}) }
        : current.carryoverRun,
      turnGroups: [],
      deliveredUsers: [],
      inFlightToolCallIds: [],
      ui: [],
      error: error ?? null,
      finalReplyReceived: false,
      stoppedBeforeExecution: undefined,
      planDraft: mode === "plan" ? null : current.planDraft,
    });
    this.states.set(sessionId, next);
    this.emit(next, { source: "begin" });
    return next;
  }

  startupStatus(sessionId: string, status: "stopping" | "stopped", editorText?: string | null, stoppedBeforeExecution?: boolean): AgentState {
    if (status === "stopped") this.awaitingFreshActivity.add(sessionId);
    const next = startupTerminalState(this.current(sessionId), status, editorText, stoppedBeforeExecution);
    this.states.set(sessionId, next);
    this.emit(next);
    return next;
  }

  preparePrompt(
    sessionId: string,
    admission: NonNullable<AgentState["admission"]>,
  ): AgentState {
    const current = this.current(sessionId);
    const next = agentStateSchema.parse({
      ...current,
      sequence: current.sequence + 1,
      status: "starting",
      busy: false,
      runId: null,
      runStartedAt: null,
      admission,
      lastAdmissionRequestId: admission.requestId,
      modelUnavailableRequestId: undefined,
      editorText: admission.text,
      error: null,
    });
    this.states.set(sessionId, next);
    this.emit(next);
    return next;
  }

  cancelAdmission(
    sessionId: string,
    requestId: string,
    revision: number,
    text: string,
  ): AgentState {
    const current = this.current(sessionId);
    if (
      current.admission?.requestId !== requestId ||
      current.admission.revision !== revision
    )
      return current;
    const next = agentStateSchema.parse({
      ...current,
      sequence: current.sequence + 1,
      status: "settled",
      busy: false,
      admission: null,
      editorText: text,
      notices: appendNotice(current.notices, "已取消等待中的 Agent 请求。"),
    });
    this.states.set(sessionId, next);
    this.emit(next);
    return next;
  }

  failAdmission(
    sessionId: string,
    requestId: string,
    revision: number,
    text: string,
    reason: string,
  ): AgentState {
    const current = this.current(sessionId);
    if (
      current.admission?.requestId !== requestId ||
      current.admission.revision !== revision
    )
      return current;
    const next = agentStateSchema.parse({
      ...current,
      sequence: current.sequence + 1,
      status: "failed",
      busy: false,
      admission: null,
      editorText: text,
      error: reason,
      notices: appendNotice(current.notices, reason),
    });
    this.states.set(sessionId, next);
    this.emit(next);
    return next;
  }

  maintenance(
    sessionId: string,
    status: "compacting" | "settled" | "failed",
    operation: "compact" | "fork" = "compact",
  ): AgentState {
    const current = this.current(sessionId);
    if (status === "compacting" && current.busy)
      throw new Error("OMP session is already running");
    const active = status === "compacting";
    const next = agentStateSchema.parse({
      ...current,
      sequence: current.sequence + 1,
      status,
      busy: active,
      runId: active ? randomUUID() : null,
      runStartedAt: active ? Date.now() : null,
      finalReplyReceived: null,
      error:
        status === "failed"
          ? operation === "fork"
            ? "OMP 历史分支复制失败。"
            : "OMP 历史压缩失败。"
          : null,
    });
    this.states.set(sessionId, next);
    this.emit(next, { source: "maintenance" });
    return next;
  }

  failStart(sessionId: string, reason: string | null, editorText?: string, modelUnavailableRequestId?: string): AgentState {
    const next = failedStartupState(this.current(sessionId), reason, editorText, modelUnavailableRequestId);
    this.states.set(sessionId, next);
    this.emit(next);
    return next;
  }

  navigated(sessionId: string, editorText: string | null): AgentState {
    const current = this.current(sessionId);
    const next = agentStateSchema.parse({
      ...current,
      sequence: current.sequence + 1,
      status: "idle",
      busy: false,
      runId: null,
      runStartedAt: null,
      editorText,
      error: null,
      carryoverParts: [],
      carryoverRun: null,
    });
    this.states.set(sessionId, next);
    this.emit(next, { source: "history" });
    return next;
  }

  ingest(
    event: BosagentRuntimeEvent,
    notify = true,
    browserArtifactId?: string,
    workerContext?: UiRequest["workerContext"],
    verifiedWorkerTool?: AgentState["tools"][number],
    approvalDecision?: LocalToolRiskResult,
  ): AgentState {
    const current = this.current(event.sessionId);
    if (current.error === replyErrorsZh.concurrent_session_limit) return current;
    const sourceRunId = event.origin?.source?.runId;
    if (sourceRunId && sourceRunId !== current.runId) return current;
    const userStop =
      event.type === "runtime.status" &&
      event.status === "interrupted" &&
      event.reason === "user_stop";
    if (userStop) this.awaitingFreshActivity.add(event.sessionId);
    if (this.awaitingFreshActivity.has(event.sessionId) && !userStop) {
      if (
        event.type === "runtime.status" ||
        (event.type === "runtime.activity" &&
          event.activity === "started" &&
          current.status === "starting")
      ) {
        if (event.type === "runtime.activity")
          this.awaitingFreshActivity.delete(event.sessionId);
      } else {
        // Stale frames from the stopped run: drop them instead of letting
        // them become the next run's live reply or tool state.
        return current;
      }
    }
    this.scheduledReplies.observe(event);
    let next: AgentState = { ...current, sequence: current.sequence + 1 };
    switch (event.type) {
      case "runtime.activity":
        if (event.activity === "started") {
          // A start frame can already be queued when the user presses Stop.
          // Never let that late frame revive the visible run while the abort is
          // in flight (or after the run has already been marked stopped).
          if (current.status === "stopping" || current.status === "stopped")
            break;
          // OMP emits agent_start for every native loop, including a queued
          // follow-up. begin() already cleared the projection for a genuinely
          // new prompt; clearing here would erase earlier assistant groups
          // whenever the next queued message starts.
          // begin() owns generation/run identity and the initial projection
          // reset. A queued native loop must keep both stable.
          next = { ...next, status: "running", busy: true };
        } else if (event.activity === "ended") {
          const activeMessageId = this.activeAssistantMessages.get(
            event.sessionId,
          );
          if (activeMessageId)
            this.rememberLateAssistantMessage(event.sessionId, activeMessageId);
        }
        // OMP agent_end can precede queued follow-ups; only session_settled ends a run.
        break;
      case "runtime.message":
        // A user message starts a new turn. The completed assistant cache is
        // only for a duplicate terminal frame from the same turn; once a
        // queued follow-up has entered the runtime, a same-text reply must be
        // allowed to become a new visible assistant turn.
        let repeatedUserFrame = false;
        let userQueueIndex = -1;
        if (event.role === "user") {
          const previousBoundary =
            this.assistantTurnBoundaries.get(event.sessionId) ?? 0;
          const openUser = this.openUserMessages.get(event.sessionId);
          const openUserText = this.openUserMessageTexts.get(event.sessionId);
          const queue = this.queues.get(event.sessionId) ?? [];
          userQueueIndex = event.origin?.source
            ? queue.findIndex(item => item.id === event.origin?.inputCause?.queueId)
            : queue.findIndex(item => item.message === event.text && (!event.queueKind || item.kind === event.queueKind));
          const completedUsers =
            this.completedUserMessages.get(event.sessionId) ?? [];
          // A replayed user message can repeat the whole lifecycle with a
          // fresh id. Treat every frame as belonging to the completed user
          // turn; otherwise its start/update frame increments the assistant
          // boundary before the terminal-frame dedupe gets a chance to run.
          // A queued follow-up/steer with the same text is explicitly present
          // in the queue, so it remains a real new turn.
          // A replay with the same native id is always the previous message,
          // even when another identical prompt is waiting in the queue.
          // Text alone is ambiguous there: the next queued prompt is real.
          repeatedUserFrame =
            completedUsers.some(
              (completed) => completed.messageId === event.messageId,
            ) ||
            (!event.origin?.source && userQueueIndex < 0 &&
              ((openUser !== undefined &&
                openUser !== event.messageId &&
                openUserText === event.text) ||
                completedUsers.some(
                  (completed) => completed.text === event.text,
                )));
          const startsNewBoundary =
            !repeatedUserFrame && openUser !== event.messageId;
          if (startsNewBoundary) {
            this.assistantTurnBoundaries.set(
              event.sessionId,
              previousBoundary + 1,
            );
            const activeMessageId = this.activeAssistantMessages.get(
              event.sessionId,
            );
            if (activeMessageId)
              this.rememberLateAssistantMessage(
                event.sessionId,
                activeMessageId,
                previousBoundary,
              );
          }
          if (event.phase === "start" || event.phase === "update")
            this.openUserMessageTexts.set(event.sessionId, event.text);
          if (event.phase === "start" || event.phase === "update")
            this.openUserMessages.set(event.sessionId, event.messageId);
          else if (!openUser || openUser === event.messageId) {
            this.openUserMessages.delete(event.sessionId);
            this.openUserMessageTexts.delete(event.sessionId);
          }
          if (event.phase === "end") {
            if (!repeatedUserFrame) {
              completedUsers.push({
                messageId: event.messageId,
                text: event.text,
              });
              if (completedUsers.length > 64)
                completedUsers.splice(0, completedUsers.length - 64);
              this.completedUserMessages.set(event.sessionId, completedUsers);
            }
          }
          if (startsNewBoundary) {
            this.completedAssistantMessages.delete(event.sessionId);
            if (next.error === replyErrorsZh.empty_reply) next.error = null;
          }
        }
        if (event.role === "user" && event.phase === "end") {
          const queue = this.queues.get(event.sessionId) ?? [];
          const deliveredItem = userQueueIndex >= 0 && !repeatedUserFrame
            ? queue[userQueueIndex]
            : undefined;
          if (deliveredItem) {
            next = {
              ...next,
              deliveredUsers: [
                ...next.deliveredUsers,
                {
                  messageId: event.messageId,
                  queueId: deliveredItem.id,
                  ...(event.messageKey ? { messageKey: event.messageKey } : {}),
                  text: deliveredItem.text,
                  attachments: deliveredItem.attachments,
                  folders: deliveredItem.folders,
                  afterGroup: next.turnGroups.length,
                },
              ].slice(-64),
            };
          }
          if (deliveredItem)
            queue.splice(userQueueIndex, 1);
          this.queues.set(event.sessionId, queue);
          next = {
            ...next,
            steering: queue
              .filter((item) => item.kind === "steer")
              .map((item) => item.text),
            followUp: queue
              .filter((item) => item.kind === "followUp")
              .map((item) => item.text),
            queueRevision:
              next.queueRevision +
              (userQueueIndex >= 0 && !repeatedUserFrame ? 1 : 0),
            queuedMessages: this.queuedMessages(event.sessionId),
          };
        }
        if (event.role === "assistant") {
          const messages =
            this.messages.get(event.sessionId) ?? new Map<string, TurnPart[]>();
          const messageBoundaries =
            this.assistantMessageBoundaries.get(event.sessionId) ??
            new Map<string, number>();
          const gen = event.origin?.processGeneration ?? "";
          const diagMsgRef = diagnosticsMessageReference(event.messageId, gen);
          const parts: TurnPart[] = (event.parts ?? [
            { type: "text", text: event.text, thinking: "", messageId: event.messageId },
          ]).map(part => part.type === "text" ? { ...part, diagnosticMessageRef: diagMsgRef } : part);
          let messageId = event.messageId;
          let messageBoundary =
            this.assistantTurnBoundaries.get(event.sessionId) ?? 0;
          const lateMessages =
            this.lateAssistantMessages.get(event.sessionId) ?? [];
          const activeMessageId = this.activeAssistantMessages.get(
            event.sessionId,
          );
          const isLateTerminal =
            event.phase === "end" &&
            lateMessages.length > 0 &&
            activeMessageId !== messageId;
          const lateIndex = isLateTerminal
              ? lateMessages.findIndex((candidate) => event.origin?.source
                  ? candidate.messageId === messageId
                  : sameTurnParts(messages.get(candidate.messageId) ?? [], parts))
              : -1;
          const selectedLateIndex = isLateTerminal
            ? lateIndex >= 0 ? lateIndex : event.origin?.source ? -1 : 0
            : -1;
          const lateMessage =
            selectedLateIndex >= 0
              ? lateMessages[selectedLateIndex]
              : undefined;
          if (isLateTerminal && lateMessage) {
            if (lateMessage.messageId !== messageId) {
              messages.delete(messageId);
              messageBoundaries.delete(messageId);
            }
            messageId = lateMessage.messageId;
            messageBoundary = lateMessage.boundary;
            lateMessages.splice(selectedLateIndex, 1);
            if (lateMessages.length > 0)
              this.lateAssistantMessages.set(event.sessionId, lateMessages);
            else this.lateAssistantMessages.delete(event.sessionId);
          }
          const completedMessages =
            this.completedAssistantMessages.get(event.sessionId) ?? [];
          const completedMessage =
            completedMessages.find(
            (candidate) =>
              candidate.boundary === messageBoundary &&
              sameTurnParts(candidate.parts, parts),
            ) ??
            completedMessages.find(
            (candidate) =>
              candidate.boundary === messageBoundary &&
              sameVisibleTurnParts(candidate.parts, parts),
          );
          const duplicateStoredMessage = [...messages.entries()].find(
            ([storedMessageId, storedParts]) =>
              storedMessageId !== messageId &&
              (messageBoundaries.get(storedMessageId) ?? messageBoundary) ===
                messageBoundary &&
              (sameTurnParts(storedParts, parts) ||
                sameVisibleTurnParts(storedParts, parts)),
          );
          // A duplicate native lifecycle can replay start/update/end with a
          // fresh id. Reconcile it at the first matching frame, not only at
          // the terminal frame; otherwise the duplicate becomes visible as a
          // second live part before the end-frame dedupe can run.
          if (!event.origin?.source && !isLateTerminal && (duplicateStoredMessage || completedMessage)) {
            messages.delete(messageId);
            messageBoundaries.delete(messageId);
            if (duplicateStoredMessage) {
              messageId = duplicateStoredMessage[0];
            } else {
              messageId = completedMessage!.messageId;
              messageBoundary = completedMessage!.boundary;
            }
          }
          const identifiedParts = parts.map((part) =>
            part.type === "text" ? { ...part, messageId } : part,
          );
          const hasParts = hasVisibleTurnParts(identifiedParts);
          if (!(event.stopReason === "error" && !hasParts && messages.get(messageId)?.length)) {
            messages.set(messageId, identifiedParts);
            messageBoundaries.set(messageId, messageBoundary);
          }
          this.messages.set(event.sessionId, messages);
          this.assistantMessageBoundaries.set(
            event.sessionId,
            messageBoundaries,
          );
          if (event.phase === "start" || event.phase === "update")
            this.activeAssistantMessages.set(event.sessionId, messageId);
          else {
            if (this.activeAssistantMessages.get(event.sessionId) === messageId)
              this.activeAssistantMessages.delete(event.sessionId);
            if (
              !isLateTerminal ||
              messageBoundary ===
                (this.assistantTurnBoundaries.get(event.sessionId) ?? 0)
            )
              this.rememberCompletedAssistantMessage(event.sessionId, {
                messageId,
                parts: identifiedParts,
                boundary: messageBoundary,
              });
          }
          const turnParts = [...messages.values()].flat();
          const turnGroups: TurnPart[][] = [];
          const groupsByBoundary = new Map<number, TurnPart[]>();
          for (const [storedMessageId, storedParts] of messages) {
            const storedBoundary =
              messageBoundaries.get(storedMessageId) ?? messageBoundary;
            let group = groupsByBoundary.get(storedBoundary);
            if (!group) {
              group = [];
              groupsByBoundary.set(storedBoundary, group);
              turnGroups.push(group);
            }
            group.push(...storedParts);
          }
          const textParts = turnParts.filter((part) => part.type === "text");
          const thinkingText = textParts.map((part) => part.thinking).join("");
          const activeThinking =
            event.thinkingPhase === "thinking_start" ||
            event.thinkingPhase === "thinking_delta" ||
            (event.phase !== "end" &&
              !event.thinkingPhase &&
              thinkingText.length > next.thinkingText.length);
          const thinkingStartedAt =
            next.thinkingStartedAt ?? (activeThinking ? Date.now() : null);
          next = {
            ...next,
            text: textParts.map((part) => part.text).join(""),
            thinkingText,
            thinkingStartedAt,
            turnParts,
            turnGroups,
          };
          next.error = nextTurnError(next.error, { stopReason: event.stopReason, error: event.error, recovered: hasParts, finalReply: event.finalReply });
          if (event.finalReply) next.finalReplyReceived = true;
          if (event.phase === "end" || event.thinkingPhase === "thinking_end")
            next = finishThinking(next);
        }
        break;
      case "runtime.ui-request": {
        const id = randomUUID();
        const options = event.options ?? [];
        const ask = event.questions ? initialAskProgress(event.questions) : undefined;
        const confirmation =
          event.method === "select" &&
          options.length === 2 &&
          options[0] === "Approve" &&
          options[1] === "Deny";
        const existing =
          confirmation && event.toolCallId
            ? next.tools.find(
                (item) =>
                  item.id === event.toolCallId &&
                  item.name === event.toolName &&
                  item.status === "running",
              )
            : undefined;
        const allowNativeApproval =
          current.busy &&
          (current.mode === "agent" || current.mode === "ask");
        const verifiedSynthetic =
          allowNativeApproval &&
          !existing &&
          !next.tools.some((item) => item.id === event.toolCallId)
            ? nativeApprovalTool(event)
            : null;
        // Ask may only auto-approve generate_image; keep other Ask tools
        // from gaining a synthetic card here.
        const askImageSynthetic =
          current.mode === "ask" &&
          verifiedSynthetic &&
          isGenerateImageToolCard(verifiedSynthetic)
            ? verifiedSynthetic
            : null;
        const synthetic =
          (current.mode === "agent" ? verifiedSynthetic : askImageSynthetic) ??
          (current.mode === "agent" &&
          current.busy &&
          !existing &&
          !next.tools.some((item) => item.id === event.toolCallId)
            ? unverifiedNativeApprovalTool(event)
            : null);
        // Worker tools are validated by OmpSubagentProjection before they
        // reach this projection, but they are not part of the root tool list.
        const verifiedTool = verifiedWorkerTool ?? existing ?? verifiedSynthetic;
        const tool = verifiedTool ?? synthetic;
        // OMP asks before tool_execution_start and Ask/Plan never synthesize a
        // card, so the frame itself carries the approval's tool identity.
        const metadataTool = verifiedTool ?? nativeApprovalTool(event);
        const approvalTool = metadataTool ?? unverifiedNativeApprovalTool(event);
        const preludeRisk = evalPreludeApprovalRisk(event);
        const toolRisk =
          preludeRisk ?? (approvalTool && event.providerSafety === false
            ? approvalDecision ?? classifyLocalTool(approvalTool, { providerSafety: event.providerSafety })
            : null);
        const rememberableTool =
          Boolean(verifiedTool) &&
          current.mode === "agent" &&
          current.busy &&
          (verifiedWorkerTool !== undefined ||
            verifiedSynthetic !== null ||
            existing !== undefined);
        const rememberable =
          rememberableTool && toolRisk?.rememberable === true;
        const baseDescription =
          metadataTool && event.providerSafety === false
            ? describeNativeApproval(metadataTool, {
                sandboxedNetwork: toolRisk?.sandboxedNetwork === true,
                evalPrelude: Boolean(preludeRisk),
              })
            : { title: event.title, message: event.message ?? "" };
        const computerAuthorizationApproval = toolRisk?.reasonCode === "computer-authorization";
        const description = computerAuthorizationApproval
          ? {
              title: "允许 Computer Use 操作电脑？",
              message: "允许 BosAgent 查看屏幕并操作桌面应用。授权会保存到设置，之后不再重复询问；你可以随时关闭。",
              i18n: {
                title: { key: "computerUse.allowComputerUseTitle" },
                message: { key: "computerUse.allowComputerUseMessage" },
              },
            }
          : baseDescription;
        this.pending.set(id, {
          automatic: !notify && (confirmation || Boolean(approvalTool)),
          sessionId: event.sessionId,
          requestId: event.requestId,
          ...(event.origin?.processGeneration ? { processGeneration: event.origin.processGeneration } : {}),
          method: event.method,
          ...(event.questions ? { questions: event.questions, ask } : {}),
          generation: current.generation,
          options,
          confirmation,
          // Synthetic preludes and eval-bridge calls belong to their enclosing tool call.
          transientToolApproval: isTransientApprovalTool(event, synthetic),
          ...(approvalTool
            ? {
                toolCallId: approvalTool.id,
                toolName: approvalTool.name,
                toolArgs: approvalTool.args,
                providerSafety: event.providerSafety,
                rememberableTool: rememberable,
                approvalPolicy: computerAuthorizationApproval
                  ? { risk: "sensitive", rememberable: false, reasonCode: "computer-authorization" }
                  : toolRisk ?? undefined,
              }
            : {}),
        });
        next = {
          ...next,
          tools: synthetic
            ? [...next.tools, synthetic]
            : tool
              ? next.tools.map((item) =>
                  item.id === tool.id ? { ...item, status: "pending" } : item,
                )
              : next.tools,
          status: "waiting_input",
          busy: true,
          ui: [
            ...next.ui,
            {
              id,
              ...(event.origin?.processGeneration ? { diagnosticApprovalRef: diagnosticsReference("approval", event.requestId, event.origin.processGeneration) } : {}),
              generation: current.generation,
              kind: approvalTool || event.method === "ask" ? "select" : confirmation ? "confirm" : event.method,
              ...(event.questions ? { questions: event.questions } : {}),
              ...description,
              options,
              prefill: event.prefill ?? "",
              ...(event.selectionMarker ? { selectionMarker: event.selectionMarker } : {}),
              ...(event.checkedIndices ? { checkedIndices: event.checkedIndices } : {}),
              ...(event.markableCount !== undefined ? { markableCount: event.markableCount } : {}),
              ...(event.canGoForward ? { canGoForward: true } : {}),
              ...(event.helpText ? { helpText: event.helpText } : {}),
              ...(workerContext ? { workerContext } : {}),
              ...(approvalTool
                ? {
                    toolCallId: approvalTool.id,
                    toolName: approvalTool.name,
                    toolArgs: approvalTool.args,
                    approvalPolicy: {
                      workspacePath: toolRisk?.workspacePath,
                      reason: toolRisk?.reason,
                      reasonCode: toolRisk?.reasonCode === "auto-review" ? "auto-review" : rememberable ? undefined : toolRisk?.reasonCode ??
                        (event.providerSafety === true ? "provider-safety" :
                        toolRisk?.risk === "critical" ? "critical" :
                        toolRisk?.risk === "sensitive" ? "sensitive" : "unverified-identity"),
                    },
                    choices: approvalTool.name === "computer" && computerAuthorizationApproval
                      ? [
                          {
                            id: "allow-computer",
                            label: "允许并记住",
                            labelKey: "computerUse.allowComputerUse",
                          },
                          {
                            id: "deny",
                            label: "拒绝",
                            labelKey: "approval.deny",
                          },
                        ]
                      : toolApprovalChoices(approvalTool.name, rememberable),
                  }
                : {}),
              ...(ask ? askPresentation(event.questions!, ask) : {}),
            },
          ],
        };
        break;
      }
      case "runtime.ui-cancel": {
        const ids = new Set<string>();
        const toolIds = new Set<string>();
        const transientIds = new Set<string>();
        for (const [id, pending] of this.pending) {
          if (
            pending.sessionId !== event.sessionId ||
            pending.requestId !== event.requestId
          ) continue;
          ids.add(id);
          if (pending.toolCallId) {
            toolIds.add(pending.toolCallId);
            if (pending.transientToolApproval) transientIds.add(pending.toolCallId);
          }
          this.pending.delete(id);
        }
        const ui = next.ui.filter((item) => !ids.has(item.id));
        const resolved = applyApprovalToolResolution(next.tools, {
          toolIds,
          transientIds,
          approved: false,
        });
        next = {
          ...next,
          ui,
          status: next.busy
            ? ui.length
              ? "waiting_input"
              : "running"
            : next.status,
          ...resolved,
        };
        break;
      }
      case "runtime.tool":
        next = projectRuntimeTool(next, event, this.pending.values(), browserArtifactId);
        break;
      case "runtime.empty-reply":
        // A native retry can also end after a tool already produced a visible result.
        if (!current.busy || current.status === "stopping" || current.error ||
            current.text.trim() || current.tools.length) return current;
        next.error = replyErrorsZh.empty_reply;
        break;
      case "runtime.prompt-result":
        if (event.status === "error")
          next = { ...next, error: event.error ?? "OMP prompt failed" };
        // Immediate steering aborts a native loop, then continues the same
        // run. A nonterminal result must not latch the UI into stopped.
        if (event.status === "aborted" && event.sessionSettled !== false)
          next = { ...next, status: "stopped" };
        if (event.sessionSettled === true || (event.status === "completed" && event.agentInvoked === false))
          next = this.settle(event.sessionId, next);
        break;
      case "runtime.command-output": {
        const previous = next.turnParts.at(-1);
        const turnParts = previous?.type === "text"
          ? [...next.turnParts.slice(0, -1), { ...previous, text: previous.text + event.text }]
          : [...next.turnParts, { type: "text" as const, text: event.text, thinking: "" }];
        next = { ...next, text: next.text + event.text, turnParts };
        break;
      }
      case "runtime.settled":
        next = this.settle(event.sessionId, next);
        break;
      case "runtime.status":
        if (event.status === MEMORY_RECALL_NOTICE && next.busy)
          next.notices = appendNotice(next.notices, event.status);
        if (event.status === "interrupted") {
          const userStopped = event.reason === "user_stop";
          next = finishThinking(next);
          this.queues.set(
            event.sessionId,
            (this.queues.get(event.sessionId) ?? []).filter(
              (item) => item.deferred,
            ),
          );
          for (const [id, request] of this.pending)
            if (request.sessionId === event.sessionId) this.pending.delete(id);
          next = {
            ...next,
            runId: null,
            runStartedAt: null,
            status: userStopped ? "stopped" : "failed",
            busy: false,
            error: userStopped
              ? null
              : (event.message ?? "OMP session was interrupted"),
            ui: [],
            steering: [],
            followUp: (this.queues.get(event.sessionId) ?? []).map(
              (item) => item.text,
            ),
            queuedMessages: this.queuedMessages(event.sessionId),
            inFlightToolCallIds: [],
            tools: next.tools.map((tool) =>
              tool.status === "running" || tool.status === "pending"
                ? {
                    ...tool,
                    status: "error",
                    output: tool.output || "OMP 运行已中断。",
                    elapsedMs: Math.max(0, Date.now() - tool.startedAt),
                  }
                : tool,
            ),
          };
        }
        break;
    }
    next = agentStateSchema.parse(next);
    this.states.set(event.sessionId, next);
    const observation = {
      source: "runtime" as const,
      published: notify,
      ...(event.type === "runtime.message" &&
      event.role === "assistant" &&
      event.finalReply
        ? {
            finalReplyText: event.parts
              ? event.parts
                  .filter((part) => part.type === "text")
                  .map((part) => part.text)
                  .join("")
              : event.text,
          }
        : {}),
      ...(event.type === "runtime.status" && event.status === "interrupted"
        ? { interrupted: true, ...(event.reason === "process_failure" ? { failureReason: event.reason } : {}) }
        : {}),
    };
    if (notify) this.emit(next, observation);
    else this.observeNotification({ state: next, ...observation });
    return next;
  }

  publish(sessionId: string): void {
    this.emit(this.current(sessionId), { source: "publish" });
  }

  notice(sessionId: string, message: AgentState["notices"][number]): void {
    const current = this.current(sessionId);
    const next = agentStateSchema.parse({
      ...current,
      sequence: current.sequence + 1,
      notices: appendNotice(current.notices, message),
    });
    this.states.set(sessionId, next);
    this.emit(next);
  }

  queue(
    sessionId: string,
    kind: "steer" | "followUp",
    text: string,
    message: string,
    options?: {
      id?: string;
      deferred?: boolean;
      attachments?: FileAttachment[];
      folders?: FolderAttachment[];
    },
  ): string {
    const id = options?.id ?? randomUUID();
    this.queues.set(sessionId, [
      ...(this.queues.get(sessionId) ?? []),
      {
        id,
        kind,
        text,
        message,
        order: this.nextProjectionQueueOrder++,
        deferred: options?.deferred,
        attachments: options?.attachments ?? [],
        folders: options?.folders ?? [],
      },
    ]);
    this.publishQueue(sessionId);
    return id;
  }

  removeQueued(sessionId: string, id: string): void {
    this.queues.set(
      sessionId,
      (this.queues.get(sessionId) ?? []).filter((item) => item.id !== id),
    );
    this.publishQueue(sessionId);
  }

  markQueuedDispatching(sessionId: string, id: string): void {
    const item = (this.queues.get(sessionId) ?? []).find(
      (item) => item.id === id,
    );
    if (!item) return;
    item.dispatching = true;
    this.publishQueue(sessionId);
  }

  markQueuedDispatched(sessionId: string, id: string, message: string): void {
    const item = (this.queues.get(sessionId) ?? []).find(
      (item) => item.id === id,
    );
    if (!item) return;
    item.deferred = false;
    item.message = message;
    this.publishQueue(sessionId);
  }

  prepareQueuedDelivery(sessionId: string, id: string, message: string): void {
    const item = (this.queues.get(sessionId) ?? []).find(
      (item) => item.id === id,
    );
    // Native user events can precede the RPC acknowledgement. Match their
    // prepared text while retaining deferred ownership until delivery.
    if (item) item.message = message;
  }

  markInterjecting(sessionId: string, id: string, message: string): void {
    const item = (this.queues.get(sessionId) ?? []).find(
      (item) => item.id === id,
    );
    if (!item) throw new Error("排队消息已不在等待区。");
    item.kind = "steer";
    item.message = message;
    item.dispatching = true;
    const queue = this.queues.get(sessionId)!;
    // Native delivery is FIFO in click order. Same-text messages must match
    // that order, while each original order remains available for Stop.
    queue.splice(queue.indexOf(item), 1);
    queue.push(item);
    this.publishQueue(sessionId);
  }

  restoreDeferred(
    sessionId: string,
    id: string,
    text: string,
    attachments: FileAttachment[],
    folders?: FolderAttachment[],
  ): void {
    const queue = this.queues.get(sessionId) ?? [];
    const item = queue.find((item) => item.id === id);
    if (item) {
      item.deferred = true;
      item.kind = "followUp";
      item.dispatching = false;
      item.folders = folders ?? item.folders;
      queue.sort((a, b) => a.order - b.order);
    } else {
      queue.unshift({
        id,
        kind: "followUp",
        text,
        message: text,
        deferred: true,
        attachments,
        folders: folders ?? [],
        order: this.nextProjectionQueueOrder++,
      });
      this.queues.set(sessionId, queue);
    }
    this.publishQueue(sessionId);
  }

  setQueuePaused(sessionId: string, paused: boolean): void {
    const current = this.current(sessionId);
    if (current.queuePaused === paused) return;
    const next = agentStateSchema.parse({
      ...current,
      sequence: current.sequence + 1,
      queueRevision: current.queueRevision + 1,
      queuePaused: paused,
    });
    this.states.set(sessionId, next);
    this.emit(next);
  }

  private queuedMessages(sessionId: string): AgentState["queuedMessages"] {
    return (this.queues.get(sessionId) ?? []).map((item) => ({
      id: item.id,
      kind: item.kind,
      text: item.text,
      withdrawable: item.deferred === true && item.dispatching !== true,
      attachments: item.attachments,
      folders: item.folders,
    }));
  }

  private publishQueue(sessionId: string): void {
    const items = this.queues.get(sessionId) ?? [];
    const state = agentStateSchema.parse({
      ...this.current(sessionId),
      sequence: this.current(sessionId).sequence + 1,
      queueRevision: this.current(sessionId).queueRevision + 1,
      steering: items
        .filter((item) => item.kind === "steer")
        .map((item) => item.text),
      followUp: items
        .filter((item) => item.kind === "followUp")
        .map((item) => item.text),
      queuedMessages: this.queuedMessages(sessionId),
    });
    this.states.set(sessionId, state);
    this.emit(state);
  }

  responseTarget(
    sessionId: string,
    id: string,
    generation: number,
    value: string | boolean | null,
    otherText?: string,
  ): OmpUiTarget {
    const request = this.pending.get(id);
    const state = this.current(sessionId);
    assertPendingUiResponse(request, state, sessionId, id, generation);
    const provenance = request.processGeneration ? { processGeneration: request.processGeneration } : {};
    if (value === null && !(request.method === "ask" && request.ask?.editing &&
        !request.questions?.[request.ask.index].form?.inputType))
      return {
        sessionId,
        ...provenance,
        requestId: request.requestId,
        method: request.method,
        cancelled: true,
      };
    if (request.method === "ask") {
      const result = answerAsk(request.questions ?? [], request.ask ?? initialAskProgress(request.questions ?? []), value, otherText);
      const target = { sessionId, ...provenance, requestId: request.requestId, method: "ask" as const };
      if ("answers" in result) return { ...target, answers: result.answers };
      const nextId = randomUUID();
      const next = agentStateSchema.parse({ ...state, sequence: state.sequence + 1,
        ui: state.ui.map(item => item.id === id ? { ...item, id: nextId, ...askPresentation(request.questions!, result.progress) } : item),
      });
      this.pending.delete(id);
      this.pending.set(nextId, { ...request, ask: result.progress });
      this.states.set(sessionId, next);
      this.emit(next);
      return { ...target, intermediate: true };
    }
    if (request.toolCallId) {
      const target = toolApprovalTarget(request, value);
      if (target.approvalScope) request.approvalScope = target.approvalScope;
      return target;
    }
    if (typeof value === "string" && isApprovalScopeChoice(value))
      throw new Error("Approval scope is only valid for tool approvals");
    if (request.confirmation) {
      if (typeof value !== "boolean")
        throw new Error("Approval choice must be a confirmation");
      return {
        sessionId,
        ...provenance,
        requestId: request.requestId,
        method: "select",
        value: value ? "Approve" : "Deny",
      };
    }
    if (request.method === "confirm") {
      if (typeof value !== "boolean")
        throw new Error("Approval choice must be a confirmation");
      return {
        sessionId,
        ...provenance,
        requestId: request.requestId,
        method: "confirm",
        confirmed: value,
      };
    }
    if (
      typeof value !== "string" ||
      (request.method === "select" && !request.options.includes(value))
    )
      throw new Error("Approval choice is invalid");
    return {
      sessionId,
      ...provenance,
      requestId: request.requestId,
      method: request.method,
      value,
    };
  }

  rememberableTool(
    sessionId: string,
    id: string,
    generation: number,
  ): AgentState["tools"][number] | null {
    const request = this.pending.get(id);
    const state = this.current(sessionId);
    if (
      !request ||
      request.sessionId !== sessionId ||
      request.generation !== generation ||
      state.generation !== generation ||
      !state.busy ||
      state.mode !== "agent" ||
      request.providerSafety !== false ||
      !request.rememberableTool
    )
      return null;
    const tool = state.tools.find(
      (item) =>
        item.id === request.toolCallId &&
        item.status === "pending" &&
        item.name === request.toolName &&
        item.args === request.toolArgs,
    );
    // The command handler revalidates the Main decision immediately before
    // persisting. Do not recompute it here without its workspace/sandbox facts.
    return tool ?? null;
  }

  acknowledgeResponse(id: string, approved = true): void {
    const request = this.pending.get(id);
    if (!request) return;
    this.pending.delete(id);
    const current = this.current(request.sessionId);
    const ui = current.ui.filter((item) => item.id !== id);
    const resolved = applyApprovalToolResolution(current.tools, {
      toolIds: request.toolCallId ? new Set([request.toolCallId]) : new Set(),
      transientIds:
        request.transientToolApproval && request.toolCallId
          ? new Set([request.toolCallId])
          : new Set(),
      approved,
    });
    const next = agentStateSchema.parse({
      ...current,
      sequence: current.sequence + 1,
      status: ui.length ? "waiting_input" : "running",
      ui,
      ...resolved,
    });
    this.states.set(request.sessionId, next);
    this.emit(next);
  }
}

type AgentAdmission = {
  requestId: string;
  hostOperationId: string;
  revision: number;
  command: Extract<ConversationCommand, { action: "prompt" }>;
  identity: string;
  fromQueue: boolean;
  aheadOfQueue: boolean;
  cancelled: boolean;
  ready: boolean;
};

export class OmpConversationAdapter {
  private readonly deferredFollowUps = new Map<
    string,
    Array<{
      id: string;
      command: Extract<ConversationCommand, { action: "followUp" }>;
      attachments: FileAttachment[];
      order: number;
    }>
  >();
  private nextQueueOrder = 0;
  private readonly interjections = new Map<
    string,
    Map<
      string,
      {
        entry: NonNullable<
          ReturnType<OmpConversationAdapter["waitingQueue"]>
        >[number];
        runId: string;
        consumed?: boolean;
      }
    >
  >();
  private readonly queueControls = new Set<string>();
  private readonly handledFailedGenerations = new Map<string, number>();
  private waitingQueue(sessionId: string) {
    return this.deferredFollowUps.get(sessionId) ?? [];
  }
  private readonly dispatchingFollowUps = new Set<string>();
  private readonly dispatchingFollowUpIds = new Map<string, string>();
  private readonly knownQueueIds = new Map<
    string,
    {
      sessionId: string;
      text: string;
      attachmentIds: string[];
    }
  >();
  private readonly queueAdmissions = new Map<
    string,
    {
      sessionId: string;
      text: string;
      attachmentIds: string[];
      promise: Promise<AgentState>;
    }
  >();
  private readonly queueEpochs = new Map<string, number>();
  private readonly stopEpochs = new Map<string, number>();
  private readonly dispatchEpochs = new Map<string, number>();
  private readonly pausedFollowUps = new Set<string>();
  private readonly starting = new Map<
    string,
    { cancelled: boolean; sent: boolean; done: Promise<void>; finish(): void }
  >();
  /** Distinguishes prompt startup from other operations that also reserve a session. */
  private readonly promptStarting = new Set<string>();
  private readonly promptSlots = new Set<string>();
  private readonly admissionRequests = new Map<
    string,
    { identity: string; entry: AgentAdmission }
  >();
  private readonly completedAdmissionRequests = new Map<string, string>();
  private admissionRevision = 0;
  private readonly idleOperations = new Map<string, Promise<unknown>>();
  private configurationOperation: Promise<unknown> | undefined;
  constructor(
    private readonly options: OmpConversationOptions,
  ) {
    this.options.projection.subscribe((state) => {
      if (!state.sessionId) return;
      if (!state.busy && !this.starting.has(state.sessionId)) this.promptSlots.delete(state.sessionId);
      const pending = this.interjections.get(state.sessionId);
      for (const [id] of pending ?? [])
        if (!state.queuedMessages.some((item) => item.id === id))
          pending!.delete(id);
      if (state.status === "failed" && !state.busy &&
          this.handledFailedGenerations.get(state.sessionId) !== state.generation) {
        // Queue-only updates after an explicit retry are not new run failures.
        this.handledFailedGenerations.set(state.sessionId, state.generation);
        // The failed native loop has ended (or its process has exited). Any
        // interjection without a user delivery frame remains a waiting item.
        if (pending?.size) this.restoreInterjections(state.sessionId);
        this.pausedFollowUps.add(state.sessionId);
        this.options.projection.setQueuePaused(state.sessionId, true);
        for (const item of this.waitingQueue(state.sessionId)) this.recordQueue(state.sessionId, item.id, "paused", "succeeded", "paused");
      }
      if (state.status === "settled")
        void this.dispatchNextFollowUp(state.sessionId);
      if (
        !state.busy &&
        ["settled", "failed", "stopped"].includes(state.status)
      ) {
        this.dispatchWaitingFollowUps();
      }
    });
  }

  observeNativeInput(observation: OmpProcessObservation): void {
    const cause = observation.fact?.inputCause;
    if (observation.frameType !== "provenance" || observation.sourceStatus !== "explicit" ||
      observation.fact?.kind !== "input_consumed" || !cause?.queueId) return;
    const pending = this.interjections.get(observation.sessionId)?.get(cause.queueId);
    if (pending && pending.runId === cause.runId) pending.consumed = true;
    this.options.hostDiagnostics?.recordMessageQueue({
      sessionId: diagnosticsSessionReference(observation.sessionId),
      processGeneration: diagnosticsReference("process", observation.processGeneration),
      inputSeq: observation.inputSeq,
      ...(cause.runId ? { runId: diagnosticsRunReference(cause.runId) } : {}),
      ...(cause.hostOperationId ? { hostOperationId: diagnosticsOperationReference(cause.hostOperationId) } : {}),
    }, { queueId: diagnosticsReference("queue", cause.queueId),
      queueRevision: this.options.projection.state(observation.sessionId).queueRevision,
      action: "delivery_observed", outcome: "succeeded" });
  }

  private recordQueue(sessionId: string, queueId: string, action: DiagnosticsFields["host.message_queue"]["action"],
    outcome: DiagnosticsFields["host.message_queue"]["outcome"] = "succeeded",
    reasonCode?: DiagnosticsFields["host.message_queue"]["reasonCode"], operationId?: string): void {
    recordQueueEvent(this.options, sessionId, queueId, action, outcome, reasonCode, operationId);
  }

  private completeAdmission(entry: AgentAdmission): void {
    if (this.admissionRequests.get(entry.requestId)?.entry === entry)
      this.admissionRequests.delete(entry.requestId);
    this.completedAdmissionRequests.set(entry.requestId, entry.identity);
    while (this.completedAdmissionRequests.size > 512)
      this.completedAdmissionRequests.delete(
        this.completedAdmissionRequests.keys().next().value!,
      );
  }

  async cancelAdmission(
    sessionId: string,
    requestId: string,
    revision: number,
    closing = false,
  ): Promise<AgentState> {
    const record = this.admissionRequests.get(requestId);
    if (
      !record ||
      record.entry.command.sessionId !== sessionId ||
      record.entry.revision !== revision
    )
      return this.options.projection.state(sessionId);
    const entry = record.entry;
    // Once begin() replaces the waiting identity with a run, a delayed
    // waiting-list click must not cancel that run.
    const current = this.options.projection.state(sessionId);
    if (!closing && entry.ready && current.admission?.requestId !== requestId)
      return current;
    entry.cancelled = true;
    const starting = this.starting.get(sessionId);
    if (starting && !starting.sent) starting.cancelled = true;
    this.admissionRequests.delete(requestId);
    const pauseFollowUps = this.waitingQueue(sessionId).length > 0;
    await this.options.clearPendingPrompt?.(sessionId, requestId).catch(() => undefined);
    if (pauseFollowUps) this.pausedFollowUps.add(sessionId);
    this.options.projection.cancelAdmission(
      sessionId,
      requestId,
      revision,
      entry.command.text,
    );
    if (pauseFollowUps) this.options.projection.setQueuePaused(sessionId, true);
    if (pauseFollowUps) for (const item of this.waitingQueue(sessionId))
      this.recordQueue(sessionId, item.id, "paused", "succeeded", "paused");
    const result = this.options.projection.state(sessionId);
    this.completeAdmission(entry);
    return result;
  }

  private async admit(
    command: Extract<ConversationCommand, { action: "prompt" }>,
    fromQueue: boolean,
    aheadOfQueue: boolean,
  ): Promise<AgentState> {
    const requestId = command.requestId ?? randomUUID();
    const hostOperationId = randomUUID();
    const sessionRef = diagnosticsSessionReference(command.sessionId);
    const operationRef = diagnosticsOperationReference(hostOperationId);
    const scope: DiagnosticsScope = { sessionId: sessionRef, hostOperationId: operationRef, commandId: diagnosticsCommandReference(requestId) };
    this.options.hostDiagnostics?.recordPromptAdmission(scope, {
      hostOperationId: operationRef,
      phase: "received",
      outcome: "succeeded",
    });
    const normalized = { ...command, requestId, hostOperationId };
    const identity = JSON.stringify({ ...normalized, requestId: undefined, hostOperationId: undefined });
    const existing = this.admissionRequests.get(requestId);
    if (existing) {
      if (existing.identity !== identity)
        throw ensureUserFacingError(
          new Error("等待请求 ID 与已接收内容不一致。"),
          "not_started",
        );
      return this.options.projection.state(command.sessionId);
    }
    const completedIdentity = this.completedAdmissionRequests.get(requestId);
    if (completedIdentity) {
      if (completedIdentity !== identity)
        throw ensureUserFacingError(
          new Error("已接收请求 ID 与内容不一致。"),
          "not_started",
        );
      return this.options.projection.state(command.sessionId);
    }
    const state = this.options.projection.state(command.sessionId);
    if (state.busy || this.starting.has(command.sessionId) ||
        this.dispatchingFollowUps.has(command.sessionId) ||
        this.idleOperations.has(command.sessionId) || this.configurationOperation)
      throw ensureUserFacingError(new Error("OMP session is already running"), "not_started");
    if (state.admission)
      throw ensureUserFacingError(
        new Error("当前会话已有 Agent 请求正在准备。"),
        "not_started",
      );
    const revision = ++this.admissionRevision;
    const entry = {
      requestId,
      hostOperationId,
      revision,
      command: normalized,
      identity,
      fromQueue,
      aheadOfQueue,
      cancelled: false,
      ready: false,
    };
    this.admissionRequests.set(requestId, { identity, entry });
    let attachments: FileAttachment[] = [];
    let folders: FolderAttachment[] = [];
    try {
      if (command.attachmentIds?.length) {
        const described = await this.options.describeQueuedAttachments?.(
          command.sessionId,
          command.attachmentIds,
        );
        if (!described) throw new Error("等待请求的附件无法核对。");
        attachments = described;
      }
      if (command.folderIds?.length) {
        const described = await this.options.describeQueuedFolders?.(
          command.sessionId,
          command.folderIds,
        );
        if (!described) throw new Error("等待请求的文件夹无法核对。");
        folders = described;
      }
      if (!fromQueue && !aheadOfQueue && this.options.persistPendingPrompt) {
        await this.options.persistPendingPrompt(command.sessionId, {
          requestId,
          text: command.text,
          attachments,
          folders,
          mode: command.mode ?? "agent",
          strategy: command.strategy ?? "single",
        });
        this.options.hostDiagnostics?.recordPromptAdmission(scope, {
          hostOperationId: operationRef,
          phase: "draft_committed",
          outcome: "succeeded",
        });
      }
    } catch (error) {
      this.admissionRequests.delete(requestId);
      this.options.hostDiagnostics?.recordPromptAdmission(scope, {
        hostOperationId: operationRef,
        phase: "received",
        outcome: "failed",
        reasonCode: "not_started",
      });
      throw ensureUserFacingError(error, "not_started");
    }
    if (entry.cancelled) {
      await this.options.clearPendingPrompt?.(command.sessionId, requestId).catch(() => undefined);
      return this.options.projection.state(command.sessionId);
    }
    this.options.projection.preparePrompt(command.sessionId, {
      requestId,
      revision,
      reason: "preparing",
      waiting: false,
      text: command.text,
      attachments,
      folders,
    });
    this.options.hostDiagnostics?.recordPromptAdmission(scope, {
      hostOperationId: operationRef,
      phase: "accepted",
      outcome: "succeeded",
    });
    if (!command.fromPhone) this.options.taskAccepted?.(requestId, 1);
    entry.ready = true;
    void this.execute(normalized, fromQueue, aheadOfQueue, undefined, true)
      .catch((error) => failPromptAdmission(this.options, entry, error))
      .finally(() => {
        this.completeAdmission(entry);
        void this.dispatchNextFollowUp(command.sessionId);
      });
    return this.options.projection.state(command.sessionId);
  }

  withdrawQueued(sessionId: string, queueId: string): AgentState {
    const queue = this.deferredFollowUps.get(sessionId) ?? [];
    const index = queue.findIndex((item) => item.id === queueId);
    if (index < 0) throw new UserFacingError({
      kind: "unavailable", outcome: "not_started", code: "queue_changed",
      reason: "这条消息已开始发送或不在等待区。",
    });
    queue.splice(index, 1);
    this.options.projection.removeQueued(sessionId, queueId);
    this.recordQueue(sessionId, queueId, "withdrawn");
    if (queue.length === 0 && !this.options.projection.state(sessionId).busy) {
      this.pausedFollowUps.delete(sessionId);
      this.options.projection.setQueuePaused(sessionId, false);
    }
    void this.dispatchNextFollowUp(sessionId);
    return this.options.projection.state(sessionId);
  }

  async sendQueued(
    command: Extract<AgentCommand, { action: "sendQueued" }>,
  ): Promise<AgentState> {
    const { sessionId, queueId, expectedQueueRevision } = command;
    const state = this.options.projection.state(sessionId);
    if (!state.queuePaused || state.busy || state.admission ||
        state.status === "stopping" || state.queueRevision !== expectedQueueRevision ||
        this.starting.has(sessionId) || this.dispatchingFollowUps.has(sessionId) ||
        this.queueControls.has(sessionId) || this.idleOperations.has(sessionId) ||
        this.configurationOperation)
      throw ensureUserFacingError(new Error("队列或任务状态已改变，请重新选择发送。"), "not_started");
    const queue = this.waitingQueue(sessionId);
    const index = queue.findIndex(item => item.id === queueId);
    if (index < 0)
      throw ensureUserFacingError(new Error("这条消息已开始发送或不在等待区。"), "not_started");
    // Selection changes priority, not content. Keep every other item in FIFO
    // and use the same admission/attachment/Stop path as an ordinary follow-up.
    this.queueControls.add(sessionId);
    try {
      const [selected] = queue.splice(index, 1);
      queue.unshift(selected);
      this.pausedFollowUps.delete(sessionId);
      this.options.projection.setQueuePaused(sessionId, false);
      for (const item of queue) this.recordQueue(sessionId, item.id, "restored");
    } finally {
      this.queueControls.delete(sessionId);
    }
    await this.dispatchNextFollowUp(sessionId);
    return this.options.projection.state(sessionId);
  }

  async interjectQueued(
    command: Extract<AgentCommand, { action: "interjectQueued" }>,
  ): Promise<AgentState> {
    const { sessionId, queueId, expectedRunId, expectedGeneration } = command;
    const state = this.options.projection.state(sessionId);
    const hostOperationId = randomUUID();
    this.recordQueue(sessionId, queueId, "interject_attempted", "succeeded", undefined, hostOperationId);
    const reject = (reason: DiagnosticsFields["host.message_queue"]["reasonCode"]) => {
      this.recordQueue(sessionId, queueId, "interject_rejected", "failed", reason, hostOperationId);
      throw ensureUserFacingError(
        new Error("当前任务已改变，消息仍保留在队列中。"),
        "not_started",
      );
    };
    const rejection = queuedSteerRejection(state, expectedRunId, expectedGeneration);
    if (rejection) reject(rejection);
    const pending = this.interjections.get(sessionId) ?? new Map();
    if (pending.has(queueId)) {
      this.recordQueue(sessionId, queueId, "interject_rejected", "noop", "already_interjecting", hostOperationId);
      return state;
    }
    if (this.queueControls.has(sessionId)) {
      this.recordQueue(sessionId, queueId, "interject_rejected", "failed", "queue_control_busy", hostOperationId);
      throw ensureUserFacingError(
        new Error("正在处理另一条队列操作，请稍后重试。"),
        "not_started",
      );
    }
    const entry = this.waitingQueue(sessionId).find(
      (item) => item.id === queueId,
    );
    if (!entry) {
      this.recordQueue(sessionId, queueId, "interject_rejected", "failed", "not_in_queue", hostOperationId);
      throw ensureUserFacingError(
        new Error("这条消息已开始发送或不在等待区。"),
        "not_started",
      );
    }
    this.queueControls.add(sessionId);
    const epoch = this.queueEpochs.get(sessionId) ?? 0;
    try {
      // A run is projected before its native prompt has been admitted.
      // Preserve input order across this startup window.
      await this.starting.get(sessionId)?.done;
      const processCurrent = this.options.host.steerGuard?.(sessionId);
      const checkCurrent = () => {
        if ((this.queueEpochs.get(sessionId) ?? 0) !== epoch ||
            queuedSteerRejection(this.options.projection.state(sessionId), expectedRunId, expectedGeneration))
          throw steerRunChanged();
        processCurrent?.();
      };
      if (entry.command.mode && entry.command.mode !== state.mode) {
        this.recordQueue(sessionId, queueId, "interject_rejected", "failed", "mode_conflict", hostOperationId);
        throw new Error("插话不能改变当前任务的权限模式。");
      }
      let input: Awaited<ReturnType<typeof this.input>>;
      try {
        input = await this.input({ ...entry.command, action: "steer" });
      } catch (error) {
        this.recordQueue(sessionId, queueId, "interject_rejected", "failed", "input_failed", hostOperationId);
        throw error;
      }
      if (!this.waitingQueue(sessionId).includes(entry)) reject("not_in_queue");
      this.deferredFollowUps.set(
        sessionId,
        this.waitingQueue(sessionId).filter((item) => item !== entry),
      );
      pending.set(queueId, { entry, runId: expectedRunId });
      this.interjections.set(sessionId, pending);
      this.options.projection.markInterjecting(
        sessionId,
        queueId,
        input.message,
      );
      this.recordQueue(sessionId, queueId, "dispatching", "succeeded", undefined, hostOperationId);
      let dispatchStarted = false;
      try {
        checkCurrent();
        await this.beforeDispatch(entry.command, queueId, checkCurrent);
        checkCurrent();
        dispatchStarted = true;
        await this.options.host.steer(sessionId, input.message, input.images, {
          runId: expectedRunId, queueId, hostOperationId,
        });
      } catch (error) {
        // An explicit native rejection is not delivery; transport loss remains pending
        // until Stop reconciles the event stream. Never resend it automatically.
        if (
          !dispatchStarted || error instanceof OmpRpcRejectedError ||
          parseUserFacingError(error)?.outcome === "not_started"
        ) {
          pending.delete(queueId);
          this.recordQueue(sessionId, queueId, error instanceof OmpRpcRejectedError ? "native_rejected" : "interject_rejected",
            "failed", error instanceof OmpRpcRejectedError ? "native_rejected" : "not_dispatched", hostOperationId);
          if ((this.queueEpochs.get(sessionId) ?? 0) === epoch)
            this.restoreInterjection(sessionId, entry, hostOperationId);
        }
        else this.recordQueue(sessionId, queueId, "dispatching", "outcome_unknown", "transport_lost", hostOperationId);
        throw error;
      }
      await this.options
        .afterAccepted?.({ ...entry.command, action: "steer" })
        .catch(() => undefined);
      return this.options.projection.state(sessionId);
    } catch (error) {
      throw ensureUserFacingError(
        error,
        parseUserFacingError(error)?.outcome ?? (pending.has(queueId) ? "not_completed" : "not_started"),
      );
    } finally {
      this.queueControls.delete(sessionId);
      if (this.options.projection.state(sessionId).status === "settled")
        void this.dispatchNextFollowUp(sessionId);
    }
  }

  private restoreInterjection(sessionId: string, entry: ReturnType<OmpConversationAdapter["waitingQueue"]>[number], operation?: string): void {
    const queue = this.waitingQueue(sessionId);
    if (queue.includes(entry) || !this.options.projection.state(sessionId).queuedMessages.some(item => item.id === entry.id))
      return;
    queue.push(entry);
    queue.sort((a, b) => a.order - b.order);
    this.deferredFollowUps.set(sessionId, queue);
    this.options.projection.restoreDeferred(sessionId, entry.id, entry.command.text, entry.attachments);
    this.recordQueue(sessionId, entry.id, "restored", "succeeded", undefined, operation);
  }

  private restoreInterjections(sessionId: string): void {
    const pendingItems = this.interjections.get(sessionId);
    this.interjections.delete(sessionId);
    for (const [id, pending] of pendingItems ?? []) {
      if (pending.consumed) this.options.projection.removeQueued(sessionId, id);
      else this.restoreInterjection(sessionId, pending.entry);
    }
  }

  async sendAheadOfQueue(
    command: Extract<ConversationCommand, { action: "prompt" }>,
    admitted = false,
  ): Promise<AgentState> {
    const { sessionId } = command;
    const state = this.options.projection.state(sessionId);
    if (
      state.busy ||
      this.starting.has(sessionId) ||
      this.queueControls.has(sessionId) ||
      !state.queuePaused ||
      state.queueRevision !== command.expectedQueueRevision ||
      !command.queueDisposition
    )
      throw ensureUserFacingError(
        new Error("队列或任务状态已改变，请重新确认发送。"),
        "not_started",
      );
    this.queueControls.add(sessionId);
    const waiting = [...this.waitingQueue(sessionId)];
    // Keep the authoritative queue until the new prompt is accepted. It cannot
    // drain while paused; definitive startup failures therefore need no replay.
    try {
      const result = await this.execute(
        { ...command, queueDisposition: undefined },
        false,
        true,
        undefined,
        admitted,
      );
      if (
        command.queueDisposition === "clear" &&
        result.status !== "stopped" &&
        result.status !== "failed"
      ) {
        const ids = new Set(waiting.map((item) => item.id));
        this.deferredFollowUps.set(
          sessionId,
          this.waitingQueue(sessionId).filter((item) => !ids.has(item.id)),
        );
        for (const id of ids) {
          this.options.projection.removeQueued(sessionId, id);
          this.recordQueue(sessionId, id, "withdrawn");
        }
      }
      if (result.status !== "stopped" && result.status !== "failed") {
        this.pausedFollowUps.delete(sessionId);
        this.options.projection.setQueuePaused(sessionId, false);
        for (const item of this.waitingQueue(sessionId)) this.recordQueue(sessionId, item.id, "restored");
      }
      return this.options.projection.state(sessionId);
    } finally {
      this.queueControls.delete(sessionId);
      void this.dispatchNextFollowUp(sessionId);
    }
  }

  cancelDeferred(sessionId: string): void {
    for (const { entry } of [...this.admissionRequests.values()])
      if (entry.command.sessionId === sessionId)
        void this.cancelAdmission(sessionId, entry.requestId, entry.revision, true).catch(() => undefined);
    this.queueEpochs.set(sessionId, (this.queueEpochs.get(sessionId) ?? 0) + 1);
    for (const [id] of this.interjections.get(sessionId) ?? []) {
      this.options.projection.removeQueued(sessionId, id);
      this.recordQueue(sessionId, id, "withdrawn", "outcome_unknown", "transport_lost");
    }
    this.interjections.delete(sessionId);
    this.pausedFollowUps.add(sessionId);
    for (const item of this.deferredFollowUps.get(sessionId) ?? []) {
      this.options.projection.removeQueued(sessionId, item.id);
      this.recordQueue(sessionId, item.id, "withdrawn");
    }
    this.deferredFollowUps.delete(sessionId);
    this.pausedFollowUps.delete(sessionId);
    this.options.projection.setQueuePaused(sessionId, false);
  }

  private async dispatchNextFollowUp(sessionId: string): Promise<void> {
    if (
      this.dispatchingFollowUps.has(sessionId) ||
      this.queueControls.has(sessionId)
    )
      return;
    if (this.pausedFollowUps.has(sessionId)) return;
    const queue = this.deferredFollowUps.get(sessionId);
    const next = queue?.[0];
    const state = this.options.projection.state(sessionId);
    if (!next || state.busy || state.admission || this.starting.has(sessionId) ||
        [...this.admissionRequests.values()].some(({ entry }) => entry.command.sessionId === sessionId)) return;
    this.dispatchingFollowUps.add(sessionId);
    queue!.shift();
    this.dispatchingFollowUpIds.set(sessionId, next.id);
    this.dispatchEpochs.set(sessionId, this.queueEpochs.get(sessionId) ?? 0);
    this.options.projection.markQueuedDispatching(sessionId, next.id);
    this.recordQueue(sessionId, next.id, "dispatching");
    try {
      const result = await this.execute(
        {
          ...next.command,
          action: "prompt",
          requestId: next.id,
          mode:
            next.command.mode ?? this.options.projection.state(sessionId).mode,
        },
        true,
        false,
        this.stopEpochs.get(sessionId) ?? 0,
      );
      if (
        result.status === "stopped" &&
        result.queuedMessages.some((item) => item.id === next.id)
      ) {
        queue!.unshift(next);
        queue!.sort((a, b) => a.order - b.order);
        this.options.projection.restoreDeferred(
          sessionId,
          next.id,
          next.command.text,
          next.attachments,
        );
        this.recordQueue(sessionId, next.id, "restored");
      }
    } catch (error) {
      const notStarted = parseUserFacingError(error)?.outcome === "not_started";
      if (
        this.dispatchEpochs.get(sessionId) !==
        (this.queueEpochs.get(sessionId) ?? 0)
      ) {
        this.options.projection.removeQueued(sessionId, next.id);
      } else if (notStarted) {
        this.pausedFollowUps.add(sessionId);
        queue!.unshift(next);
        queue!.sort((a, b) => a.order - b.order);
        this.options.projection.restoreDeferred(
          sessionId,
          next.id,
          next.command.text,
          next.attachments,
        );
        this.recordQueue(sessionId, next.id, "native_rejected", "failed", "native_rejected");
        this.recordQueue(sessionId, next.id, "restored");
      } else {
        if (queue?.length) this.pausedFollowUps.add(sessionId);
        this.options.projection.removeQueued(sessionId, next.id);
        this.recordQueue(sessionId, next.id, "dispatching", "outcome_unknown", "transport_lost");
      }
      this.options.projection.setQueuePaused(
        sessionId,
        this.pausedFollowUps.has(sessionId),
      );
      for (const item of queue ?? []) this.recordQueue(sessionId, item.id, "paused", "succeeded", "paused");
      if (
        this.dispatchEpochs.get(sessionId) ===
        (this.queueEpochs.get(sessionId) ?? 0)
      )
        this.options.projection.notice(
          sessionId,
          `${notStarted ? "排队消息未发送。" : "排队消息是否送达尚不能确认，请核对历史和草稿。"}` +
            `${this.pausedFollowUps.has(sessionId) ? "后续等待项已暂停。" : ""}` +
            failureReason(error),
        );
    } finally {
      this.dispatchingFollowUps.delete(sessionId);

      this.dispatchingFollowUpIds.delete(sessionId);
      this.dispatchEpochs.delete(sessionId);
      if (this.options.projection.state(sessionId).status === "settled")
        void this.dispatchNextFollowUp(sessionId);
      this.dispatchWaitingFollowUps();
    }
  }

  private dispatchWaitingFollowUps(): void {
    for (const [sessionId, queue] of this.deferredFollowUps)
      if (queue.length) void this.dispatchNextFollowUp(sessionId);
  }

  startScheduledPrompt(sessionId: string, text: string, origin?: ScheduledPromptOrigin) {
    return startScheduledPrompt(this.options, sessionId, origin, () =>
      this.execute({ action: "prompt", sessionId, text, mode: "ask" }, false, false, undefined, false, origin));
  }

  /** Includes preparation before a session has published its first state. */
  hasActiveTasks(): boolean {
    return this.blockingWork().length > 0;
  }

  blockingWork(includePausedFollowUps = true) {
    return conversationBlockers({ configuration: Boolean(this.configurationOperation),
      starting: this.starting, admissions: this.admissionRequests, operations: this.idleOperations,
      queue: this.queueAdmissions, dispatching: this.dispatchingFollowUps,
      deferred: this.deferredFollowUps, states: this.options.projection.allStates() }, includePausedFollowUps);
  }

  isBusy(sessionId: string): boolean {
    return (
      Boolean(this.configurationOperation) ||
      this.starting.has(sessionId) ||
      this.dispatchingFollowUps.has(sessionId) ||
      Boolean(this.deferredFollowUps.get(sessionId)?.length) ||
      [...this.admissionRequests.values()].some(
        (item) => item.entry.command.sessionId === sessionId,
      ) ||
      this.idleOperations.has(sessionId) ||
      this.options.projection.state(sessionId).busy
    );
  }

  /** A follow-up run waits for the user's turn instead of preempting it. */
  isScheduledSessionBusy(sessionId: string): boolean {
    return this.isBusy(sessionId);
  }

  /** Lets a run report "waiting for the user" instead of "running" (PRD 9). */
  async scheduledSessionState(
    sessionId: string,
  ): Promise<{ phase: "running" | "waiting_input" | "idle" }> {
    if (this.options.projection.state(sessionId).status === "waiting_input")
      return { phase: "waiting_input" };
    return { phase: this.isBusy(sessionId) ? "running" : "idle" };
  }

  async runConfigurationOperation<T>(task: () => Promise<T>): Promise<T> {
    if (this.blockingWork(false).length > 0) {
      throw new ConfigurationBlockedError();
    }
    // Reserve before awaiting the vault or stopping cached credential holders.
    const operation = Promise.resolve().then(task);
    this.configurationOperation = operation;
    try {
      return await operation;
    } finally {
      this.configurationOperation = undefined;
    }
  }

  async runIdleOperation<T>(
    sessionId: string,
    task: () => Promise<T>,
  ): Promise<T> {
    if (this.isBusy(sessionId))
      throw new Error("OMP session is already running");
    // Reserve synchronously before the first async filesystem/RPC operation.
    const operation = Promise.resolve().then(task);
    this.idleOperations.set(sessionId, operation);
    try {
      return await operation;
    } finally {
      this.idleOperations.delete(sessionId);
    }
  }

  async fork(
    sessionId: string,
    entryId: string,
    position: "before" | "at",
    editorText: string | null,
  ): Promise<string> {
    if (!this.options.host.forkSession)
      throw new Error("OMP history fork is unavailable");
    if (this.isBusy(sessionId))
      throw new Error("OMP session is already running");
    const previous = this.options.projection.state(sessionId);
    this.options.projection.maintenance(sessionId, "compacting");
    const starting = beginConversationStartup();
    this.starting.set(sessionId, starting);
    const checkCancellation = () => {
      if (starting.cancelled) throw new Error("操作已停止。");
    };
    try {
      const selection = await this.options.selectionFor(sessionId);
      checkCancellation();
      await this.options.host.resumeSession(
        sessionId,
        selection,
        permissionProfileForMode(previous.mode),
      );
      checkCancellation();
      // A native fork creates an independent persisted journal. Once creation
      // starts, finish adopting it before acknowledging Stop; do not lose data.
      const fork = await this.options.host.forkSession(
        sessionId,
        entryId,
        position,
      );
      this.options.projection.begin(
        fork.sessionId,
        previous.mode,
        selection.modelId,
      );
      this.options.projection.navigated(fork.sessionId, editorText);
      this.options.projection.maintenance(sessionId, "settled");
      return fork.sessionId;
    } catch (error) {
      if (starting.cancelled)
        this.options.projection.startupStatus(sessionId, "stopped");
      else this.options.projection.maintenance(sessionId, "failed", "fork");
      throw error;
    } finally {
      this.starting.delete(sessionId);
      starting.finish();
    }
  }

  async navigate(
    sessionId: string,
    entryId: string,
    editorText: string | null,
  ): Promise<AgentState> {
    if (!this.options.host.navigateSession)
      throw new Error("OMP history navigation is unavailable");
    if (this.isBusy(sessionId))
      throw new Error("OMP session is already running");
    const starting = beginConversationStartup();
    this.starting.set(sessionId, starting);
    const checkCancellation = () => {
      if (starting.cancelled) throw new Error("操作已停止。");
    };
    let begun = false;
    let resumed = false;
    try {
      const selection = await this.options.selectionFor(sessionId);
      checkCancellation();
      const mode = this.options.projection.state(sessionId).mode;
      this.options.projection.begin(sessionId, mode, selection.modelId);
      begun = true;
      await this.options.host.resumeSession(
        sessionId,
        selection,
        permissionProfileForMode(mode),
      );
      resumed = true;
      checkCancellation();
      starting.sent = true;
      const result = await this.options.host.navigateSession(
        sessionId,
        entryId,
      );
      if (result.cancelled || result.aborted)
        throw new Error("分支切换已取消。");
      checkCancellation();
      return this.options.projection.navigated(sessionId, editorText);
    } catch (error) {
      if (resumed)
        await this.options.host.stopSession?.(sessionId).catch(() => undefined);
      if (starting.cancelled)
        this.options.projection.startupStatus(sessionId, "stopped");
      else if (begun)
        this.options.projection.failStart(sessionId, failureReason(error));
      if (starting.cancelled) return this.options.projection.state(sessionId);
      this.options.logFailure?.({ sessionId, operation: "navigate", error });
      throw error;
    } finally {
      this.starting.delete(sessionId);
      starting.finish();
    }
  }

  async compact(sessionId: string): Promise<AgentState> {
    const hostOperationId = randomUUID();
    const sessionRef = diagnosticsSessionReference(sessionId);
    const scope: DiagnosticsScope = { sessionId: sessionRef, hostOperationId };
    if (!this.options.host.compactSession)
      throw new Error("OMP compaction is unavailable");
    if (this.isBusy(sessionId))
      throw new Error("OMP session is already running");
    this.options.projection.maintenance(sessionId, "compacting");
    const starting = beginConversationStartup();
    this.starting.set(sessionId, starting);
    const checkCancellation = () => {
      if (starting.cancelled) throw new Error("操作已停止。");
    };
    let resumed = false;
    try {
      const selection = await this.options.selectionFor(sessionId);
      checkCancellation();
      await this.options.host.resumeSession(sessionId, selection);
      resumed = true;
      checkCancellation();
      starting.sent = true;
      await this.options.host.compactSession(sessionId);
      checkCancellation();
      this.options.hostDiagnostics?.recordPromptConfig(scope, {
        hostOperationId,
        item: "compaction",
        outcome: "succeeded",
      });
      return this.options.projection.maintenance(sessionId, "settled");
    } catch (error) {
      this.options.hostDiagnostics?.recordPromptConfig(scope, {
        hostOperationId,
        item: "compaction",
        outcome: "failed",
        ...(starting.cancelled ? {} : { reasonCode: "rpc_failed" as const }),
      });
      if (resumed)
        await this.options.host.stopSession?.(sessionId).catch(() => undefined);
      if (starting.cancelled)
        this.options.projection.startupStatus(sessionId, "stopped");
      else this.options.projection.maintenance(sessionId, "failed");
      if (starting.cancelled) return this.options.projection.state(sessionId);
      throw error;
    } finally {
      this.starting.delete(sessionId);
      starting.finish();
    }
  }

  async stopScheduledPrompt(sessionId: string): Promise<void> {
    await this.stop({
      sessionId,
      runId: this.options.projection.state(sessionId).runId,
    });
  }

  beginMemoryRevocation(sessionId: string): (() => boolean) | undefined {
    const { busy, status, runId, generation } = this.options.projection.state(sessionId);
    if (!busy || !runId || status === "stopping") return;
    const starting = this.starting.get(sessionId);
    if (starting && !starting.sent) starting.cancelled = true;
    this.pauseQueue(sessionId);
    this.options.projection.startupStatus(sessionId, "stopping");
    return () => {
      const current = this.options.projection.state(sessionId);
      return current.runId === runId && current.generation === generation;
    };
  }

  private pauseQueue(sessionId: string): void {
    this.pausedFollowUps.add(sessionId);
    this.options.projection.setQueuePaused(sessionId, true);
    for (const item of this.waitingQueue(sessionId))
      this.recordQueue(sessionId, item.id, "paused", "succeeded", "paused");
  }

  async stop(command: {
    sessionId: string;
    runId: string | null;
  }): Promise<AgentState> {
    const state = this.options.projection.state(command.sessionId);
    // Stop is user intent. A stale click is harmless and must not surface as an
    // IPC error; importantly, it still cannot abort a newer run.
    if (command.runId !== state.runId) return state;
    this.stopEpochs.set(
      command.sessionId,
      (this.stopEpochs.get(command.sessionId) ?? 0) + 1,
    );
    for (const { entry } of this.admissionRequests.values()) {
      if (entry.command.sessionId === command.sessionId &&
          (!entry.ready || state.admission?.requestId === entry.requestId))
        await this.cancelAdmission(command.sessionId, entry.requestId, entry.revision, true);
    }
    this.pauseQueue(command.sessionId);
    const abortOrStopProcess = async () => {
      // Stop is an explicit user cancellation. Do not wait for OMP's abort
      // request to drain a potentially blocked root/worker loop; stop the
      // owning process directly. The projection was already marked stopping
      // above, so the UI responds before process teardown completes.
      if (this.options.host.stopSession) {
        await this.options.host.stopSession.call(this.options.host, command.sessionId);
        return;
      }
      const abortSession = this.options.host.abortSession;
      if (!abortSession) throw new Error("OMP stop is unavailable");
      await abortSession.call(this.options.host, command.sessionId, command.runId ?? undefined);
    };
    const idleOperation = this.idleOperations.get(command.sessionId);
    if (idleOperation) {
      await idleOperation.catch(() => undefined);
      return this.options.projection.state(command.sessionId);
    }
    const starting = this.starting.get(command.sessionId);
    if (starting) {
      starting.cancelled = true;
      this.options.projection.startupStatus(command.sessionId, "stopping");
      if (starting.sent) {
        await abortOrStopProcess();
        await this.options.flushRuntimeEvents?.(command.sessionId);
      }
      await starting.done;
    } else if (state.busy) {
      // Project this synchronously before waiting for OMP's native abort RPC.
      // The RPC may wait for the agent loop and must not be the first visible
      // indication that Stop was accepted.
      this.options.projection.startupStatus(command.sessionId, "stopping");
      await abortOrStopProcess();
      await this.options.flushRuntimeEvents?.(command.sessionId);
      const current = this.options.projection.state(command.sessionId);
      if (current.busy && current.runId === command.runId)
        this.options.projection.startupStatus(command.sessionId, "stopped");
    }
    this.restoreInterjections(command.sessionId);
    await this.flushReplyPersistence(command.sessionId);
    return this.options.projection.state(command.sessionId);
  }

  async flushReplyPersistence(sessionId?: string): Promise<void> {
    await this.options.flushReplyPersistence?.(sessionId);
  }

  async execute(
    command: ConversationCommand,
    fromQueue = false,
    aheadOfQueue = false,
    expectedStopEpoch?: number,
    admitted = false,
    originatingJob?: Readonly<{ jobId: string }>,
  ): Promise<AgentState> {
    return updateAdmission.run(() => this.executeAdmitted(command, fromQueue, aheadOfQueue, expectedStopEpoch, admitted, originatingJob), fromQueue);
  }

  private async executeAdmitted(
    command: ConversationCommand,
    fromQueue = false,
    aheadOfQueue = false,
    expectedStopEpoch?: number,
    admitted = false,
    originatingJob?: Readonly<{ jobId: string }>,
  ): Promise<AgentState> {
    const jobId = originatingJob?.jobId;
    if (this.options.normalizeCommand) {
      try {
        command = await this.options.normalizeCommand(command);
      } catch (error) {
        throw ensureUserFacingError(error, "not_started");
      }
    }
    if (this.configurationOperation)
      throw ensureUserFacingError(new Error("OMP session is already running"), "not_started");
    if (command.attachmentPaths?.length)
      throw ensureUserFacingError(
        new Error("Renderer cannot supply attachment file paths"),
        "not_started",
      );
    if (
      !this.options.prepareInput &&
      (command.attachmentIds?.length || command.mentionPaths?.length)
    )
      throw ensureUserFacingError(
        new Error("OMP prompt attachments are not connected yet"),
        "not_started",
      );
    if (command.action === "steer") {
      const state = this.options.projection.state(command.sessionId);
      assertSteerTarget(command, state);
      if (!state.busy || state.status === "stopping")
        return this.execute({ ...command, action: "followUp" }, fromQueue);
    }
    if (command.action === "followUp") {
      const queue = this.deferredFollowUps.get(command.sessionId) ?? [];
      const id = command.queueId ?? randomUUID();
      const identity = {
        sessionId: command.sessionId,
        text: command.text,
        attachmentIds: command.attachmentIds ?? [],
      };
      const epoch = this.queueEpochs.get(command.sessionId) ?? 0;
      const admitted = this.queueAdmissions.get(id);
      const known = admitted ?? this.knownQueueIds.get(id);
      if (known) {
        if (
          known.sessionId !== identity.sessionId ||
          known.text !== identity.text ||
          JSON.stringify(known.attachmentIds) !==
            JSON.stringify(identity.attachmentIds)
        )
          throw ensureUserFacingError(
            new Error("排队消息 ID 与已接收内容不一致。"),
            "not_started",
          );
        if (admitted) return admitted.promise;
        if (
          !queue.some((item) => item.id === id) &&
          this.dispatchingFollowUpIds.get(command.sessionId) !== id &&
          !this.options.projection
            .state(command.sessionId)
            .queuedMessages.some((item) => item.id === id)
        )
          throw ensureUserFacingError(
            new Error("这条排队消息已经撤回或处理。"),
            "not_started",
          );
        return this.options.projection.state(command.sessionId);
      }
      const promise = (async () => {
        let attachments: FileAttachment[] | undefined;
        let folders: FolderAttachment[] | undefined;
        try {
          attachments = command.attachmentIds?.length
            ? await this.options.describeQueuedAttachments?.(
                command.sessionId,
                command.attachmentIds,
              )
            : [];
          folders = command.folderIds?.length
            ? await this.options.describeQueuedFolders?.(
                command.sessionId,
                command.folderIds,
              )
            : [];
        } catch (error) {
          throw ensureUserFacingError(error, "not_started");
        }
        if (command.attachmentIds?.length && !attachments)
          throw ensureUserFacingError(
            new Error("排队消息的附件无法核对。"),
            "not_started",
          );
        if (command.folderIds?.length && !folders)
          throw ensureUserFacingError(
            new Error("排队消息的文件夹无法核对。"),
            "not_started",
          );
        if ((this.queueEpochs.get(command.sessionId) ?? 0) !== epoch)
          throw ensureUserFacingError(
            new Error("会话已关闭，排队消息未发送。"),
            "not_started",
          );
        this.knownQueueIds.set(id, identity);
        queue.push({
          id,
          command,
          attachments: attachments ?? [],
          order: this.nextQueueOrder++,
        });
        const queuedFolders = folders ?? [];
        this.deferredFollowUps.set(command.sessionId, queue);
        this.options.projection.queue(
          command.sessionId,
          "followUp",
          command.text,
          command.text,
          { id, deferred: true, attachments, folders: queuedFolders },
        );
        this.recordQueue(command.sessionId, id, "enqueued");
        if (!command.fromPhone) this.options.taskAccepted?.(id, 1);
        void this.dispatchNextFollowUp(command.sessionId);
        return this.options.projection.state(command.sessionId);
      })();
      this.queueAdmissions.set(id, { ...identity, promise });
      try {
        return await promise;
      } finally {
        this.queueAdmissions.delete(id);
      }
    }
    if (command.action === "prompt") {
      const currentState = this.options.projection.state(command.sessionId);
      const promptAlreadyActive = this.promptStarting.has(command.sessionId);
      if (
        promptAlreadyActive &&
        command.requestId &&
        currentState.lastAdmissionRequestId === command.requestId
      )
        return this.admit(command, fromQueue, aheadOfQueue);
      if (!admitted && command.rejectIfBusy &&
          (currentState.admission || this.isBusy(command.sessionId)) &&
          !(command.requestId && this.admissionRequests.get(command.requestId)?.entry.command.sessionId === command.sessionId))
        throw ensureUserFacingError(new Error("当前任务正在准备或运行。"), "not_started");
      if (
        (currentState.admission && currentState.admission.requestId !== command.requestId) ||
        [...this.admissionRequests.values()].some(({ entry }) =>
          entry.command.sessionId === command.sessionId && entry.requestId !== command.requestId && !entry.ready) ||
        (promptAlreadyActive && currentState.lastAdmissionRequestId !== command.requestId)
      )
        return this.execute({
          action: "followUp",
          sessionId: command.sessionId,
          queueId: command.requestId ?? randomUUID(),
          text: command.text,
          fromPhone: command.fromPhone,
          mode: command.mode,
          strategy: command.strategy,
          attachmentIds: command.attachmentIds,
          mentionPaths: command.mentionPaths,
        });
      if (
        (command.mode ?? "agent") === "agent" &&
        this.options.persistPendingPrompt &&
        !fromQueue &&
        !admitted
      )
        return this.admit(command, fromQueue, aheadOfQueue);
      if (admitted && command.requestId) {
        const waiting = this.admissionRequests.get(command.requestId)?.entry;
        if (
          !waiting ||
          waiting.cancelled ||
          this.options.projection.state(command.sessionId).admission
            ?.requestId !== command.requestId
        )
          return this.options.projection.state(command.sessionId);
      }
      if (!aheadOfQueue && command.queueDisposition)
        return this.sendAheadOfQueue(command, admitted);
      if (
        !aheadOfQueue &&
        this.options.projection.state(command.sessionId).queuePaused &&
        this.waitingQueue(command.sessionId).length &&
        !fromQueue
      )
        throw ensureUserFacingError(
          new Error("请确认如何处理暂停的排队消息。"),
          "not_started",
        );
      if (
        fromQueue &&
        expectedStopEpoch !== (this.stopEpochs.get(command.sessionId) ?? 0)
      )
        throw ensureUserFacingError(
          new Error("任务已停止，排队消息保持等待。"),
          "not_started",
        );
      if (
        fromQueue &&
        this.dispatchEpochs.get(command.sessionId) !==
          (this.queueEpochs.get(command.sessionId) ?? 0)
      )
        throw ensureUserFacingError(
          new Error("会话已关闭，排队消息未发送。"),
          "not_started",
        );
      if (command.expertId && !this.options.prepareExpert)
        throw new Error("OMP experts are not connected yet");
      const mode = command.mode ?? "agent";
      if (
        (this.deferredFollowUps.get(command.sessionId)?.length &&
          !fromQueue &&
          !aheadOfQueue &&
          !admitted) ||
        (this.dispatchingFollowUps.has(command.sessionId) && !fromQueue) ||
        (this.isBusy(command.sessionId) &&
          !fromQueue &&
          !aheadOfQueue &&
          !admitted) ||
        (this.isBusy(command.sessionId) &&
          fromQueue &&
          this.options.projection.state(command.sessionId).busy)
      )
        throw new Error("OMP session is already running");
      if (
        aheadOfQueue &&
        (this.options.projection.state(command.sessionId).busy ||
          this.starting.has(command.sessionId) ||
          this.idleOperations.has(command.sessionId) ||
          this.configurationOperation)
      )
        throw ensureUserFacingError(
          new Error("OMP session is already running"),
          "not_started",
        );
      if (admitted && this.options.projection.state(command.sessionId).busy)
        throw ensureUserFacingError(
          new Error("OMP session is already running"),
          "not_started",
        );
      const hostOperationId = ("hostOperationId" in command && typeof command.hostOperationId === "string")
        ? command.hostOperationId
        : (command.requestId ? this.admissionRequests.get(command.requestId)?.entry.hostOperationId : undefined) ?? randomUUID();
      const starting = beginConversationStartup();
      this.starting.set(command.sessionId, starting);
      this.promptStarting.add(command.sessionId);
      const hasSlot = this.promptSlots.size < concurrentSessionLimit;
      if (hasSlot) this.promptSlots.add(command.sessionId);
      let reserved: AgentState | null = null;
      let runId: string | undefined;
      const isCurrentReservation = () => {
        if (!reserved) return true;
        const current = this.options.projection.state(command.sessionId);
        return (
          current.busy &&
          current.runId === reserved.runId &&
          current.generation === reserved.generation
        );
      };
      const checkCancellation = () => {
        if (
          starting.cancelled ||
          !isCurrentReservation() ||
          (fromQueue &&
            expectedStopEpoch !== (this.stopEpochs.get(command.sessionId) ?? 0))
        )
          throw new Error("操作已停止。");
      };
      let begun = false;
      let resourceSubmissionStarted = false;
      let localCommandCompleted = false;
      let stage = "prepareExpert";
      try {
        let selection;
        if (hasSlot) {
          await this.options.prepareExpert?.(command);
          checkCancellation();
          stage = "selectionFor";
          selection = await this.options.selectionFor(command.sessionId);
          checkCancellation();
          stage = "preflightCredentials";
          await this.options.host.preflightCredentials?.(selection);
          checkCancellation();
        }
        stage = "flushRuntimeEvents";
        await this.options.flushRuntimeEvents?.(command.sessionId);
        checkCancellation();
        // Reserve activity before async authorization/startup so another session's
        // concurrent-write gate can see this pending run.
        stage = "projection.begin";
        if (
          aheadOfQueue &&
          command.expectedQueueRevision !==
            this.options.projection.state(command.sessionId).queueRevision
        )
          throw new Error("队列已改变，请重新确认发送。");
        if (!selection && fromQueue) throw new Error(replyErrorsZh.concurrent_session_limit);
        reserved = this.options.projection.begin(
          command.sessionId,
          mode,
          selection?.modelId ?? currentState.model,
          fromQueue ? undefined : command.requestId,
          (!hasSlot || (command.fromPhone && command.requestId)) ? promptPreview(command, currentState) : undefined,
          hasSlot ? undefined : replyErrorsZh.concurrent_session_limit,
        );
        if (!selection) {
          finishCapacityReply(this.options, command, reserved, jobId);
          return reserved;
        }
        runId = reserved.runId!;
        begun = true;
        stage = "authorizePrompt";
        await this.options.authorizePrompt?.(command);
        checkCancellation();
        stage = "resumeSession";
        await this.options.host.resumeSession(
          command.sessionId,
          selection,
          permissionProfileForMode(mode),
        );
        checkCancellation();
        stage = "prepareInput";
        const input = await this.input(command);
        checkCancellation();
        this.options.hostDiagnostics?.recordPromptAdmission(
          { sessionId: diagnosticsSessionReference(command.sessionId), runId: diagnosticsRunReference(runId), hostOperationId: diagnosticsOperationReference(hostOperationId) },
          { hostOperationId: diagnosticsOperationReference(hostOperationId), phase: "input_prepared", outcome: "succeeded" },
        );
        stage = "beforePrompt";
        await this.options.beforePrompt?.(command.sessionId, runId,
          { runId, hostOperationId, ...(jobId ? { jobId } : {}), ...(fromQueue ? { queueId: this.dispatchingFollowUpIds.get(command.sessionId) } : {}) },
          input.message);
        checkCancellation();
        if (fromQueue) {
          const queueId = this.dispatchingFollowUpIds.get(command.sessionId);
          if (queueId)
            this.options.projection.prepareQueuedDelivery(
              command.sessionId,
              queueId,
              input.message,
            );
        }
        stage = "beforeDispatch";
        const reportPrompt = jobId ? scheduledReportPrompt(command.text) : undefined;
        await this.beforeDispatch(reportPrompt ? { ...command, text: reportPrompt.output } : command,
          command.requestId ?? (fromQueue ? this.dispatchingFollowUpIds.get(command.sessionId) : undefined) ?? runId,
          checkCancellation, () => { resourceSubmissionStarted = true; });
        checkCancellation();
        starting.sent = true;
        if (jobId) this.options.taskAccepted?.(jobId, 2);
        stage = "host.prompt";
        const promptResult = await this.options.host.prompt(
          command.sessionId,
          input.message,
          input.images,
          runId,
          { runId, hostOperationId, ...(jobId ? { jobId } : {}), ...(fromQueue ? { queueId: this.dispatchingFollowUpIds.get(command.sessionId) } : {}) },
        );
        this.options.hostDiagnostics?.recordPromptAdmission(
          { sessionId: diagnosticsSessionReference(command.sessionId), runId: diagnosticsRunReference(runId), hostOperationId: diagnosticsOperationReference(hostOperationId) },
          { hostOperationId: diagnosticsOperationReference(hostOperationId), phase: "dispatched", outcome: "succeeded" },
        );
        // first, then settle after releasing the startup reservation below.
        if (isRecord(promptResult) && promptResult.agentInvoked === false) {
          await this.options.flushRuntimeEvents?.(command.sessionId);
          localCommandCompleted = true;
        }
        if (!fromQueue && !aheadOfQueue && command.requestId)
          await this.options.clearPendingPrompt?.(
            command.sessionId,
            command.requestId,
          ).catch(() => undefined);
        if (fromQueue) {
          const queueId = this.dispatchingFollowUpIds.get(command.sessionId);
          if (queueId)
            this.options.projection.markQueuedDispatched(
              command.sessionId,
              queueId,
              input.message,
            );
        }
        stage = "afterAccepted";
        await this.options.afterAccepted?.(command).catch(() => undefined);
        if (
          !fromQueue &&
          !aheadOfQueue &&
          !["stopping", "stopped", "failed"].includes(this.options.projection.state(command.sessionId).status)
        ) {
          this.pausedFollowUps.delete(command.sessionId);
          this.options.projection.setQueuePaused(command.sessionId, false);
          for (const item of this.waitingQueue(command.sessionId))
            this.recordQueue(command.sessionId, item.id, "restored", "succeeded", undefined, hostOperationId);
        }
      } catch (error) {
        const userError = ensureUserFacingError(
          error,
          stage === "beforeDispatch" ? parseUserFacingError(error)?.outcome ?? "not_started" : starting.sent ? "not_completed" : "not_started",
        );
        const failureStage = stage;
        const current = this.options.projection.state(command.sessionId);
        const externallyStopped =
          begun &&
          !starting.cancelled &&
          current.status === "stopped" &&
          current.runId !== runId;
        let cleanupError: unknown;
        let cleanupStage: string | undefined;
        if (begun) {
          cleanupStage = "stopSession";
          try {
            const release = !starting.sent
              ? this.options.host.releaseScheduledSession ?? this.options.host.stopSession
              : this.options.host.stopSession;
            await release?.call(this.options.host, command.sessionId);
          } catch (stopError) {
            cleanupError = stopError;
          }
        }
        const deliveryId = command.requestId ?? runId;
        const restoreAfterStop = starting.cancelled && !starting.sent && !fromQueue
          && !resourceSubmissionStarted && (!deliveryId ||
            await this.options.canRestoreStoppedPrompt?.(command.sessionId, deliveryId).catch(() => false) !== false);
        if (starting.cancelled)
          this.options.projection.startupStatus(command.sessionId, "stopped",
            restoreAfterStop ? command.text : null, !starting.sent && !restoreAfterStop);
        else if (begun && !externallyStopped)
          this.options.projection.failStart(
            command.sessionId,
            failureReason(userError),
            !starting.sent || userError.detail.outcome === "not_started" ? command.text : undefined,
          );
        // Clear only this request's draft when a send may already exist.
        if ((starting.sent || (starting.cancelled && !restoreAfterStop)) && !fromQueue && command.requestId)
          await this.options
            .clearPendingPrompt?.(command.sessionId, command.requestId)
            .catch(() => undefined);
        // Cancellation is a completed user action, not a failed prompt. Do
        // not rethrow the internal sentinel through the renderer IPC channel.
        if (starting.cancelled || externallyStopped)
          return this.options.projection.state(command.sessionId);
        this.options.logFailure?.({
          sessionId: command.sessionId,
          operation: "prompt",
          error,
          stage: failureStage,
          runId,
          requestId: command.requestId,
          cancelled: starting.cancelled,
          cleanupError,
          cleanupStage,
        });
        if (!begun && !jobId && !fromQueue && userError.detail.code === "model_unavailable")
          return await finishUnavailableModel(this.options, command, userError, checkCancellation);
        throw userError;
      } finally {
        this.starting.delete(command.sessionId);
        this.promptStarting.delete(command.sessionId);
        if (!this.options.projection.state(command.sessionId).busy) this.promptSlots.delete(command.sessionId);
        starting.finish();
      }
      if (localCommandCompleted && !starting.cancelled &&
          this.options.projection.state(command.sessionId).runId === runId) {
        this.options.projection.ingest({
          sessionId: command.sessionId,
          type: "runtime.prompt-result",
          status: "completed",
          agentInvoked: false,
        });
      }
      return this.options.projection.state(command.sessionId);
    }
    return dispatchSteer(command, this.options, {
      input: value => this.input(value),
      beforeDispatch: (value, id, check) => this.beforeDispatch(value, id, check),
      record: (...args) => this.recordQueue(...args),
    });
  }

  private async beforeDispatch(command: ConversationCommand, deliveryId: string, checkCurrent = () => {}, resourceSubmissionStarted?: () => void): Promise<void> {
    try { await this.options.beforeDispatch?.(command, deliveryId, checkCurrent, resourceSubmissionStarted); }
    catch (error) { throw ensureUserFacingError(error, parseUserFacingError(error)?.outcome ?? "not_started"); }
  }

  private input(command: ConversationCommand) {
    return (
      this.options.prepareInput?.(command) ??
      Promise.resolve({ message: command.text, images: [] })
    );
  }
}
