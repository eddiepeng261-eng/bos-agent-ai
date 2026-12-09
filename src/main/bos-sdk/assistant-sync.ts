import type { ReplySyncFailureReason } from "../../shared/host-failure-diagnostics";
import { retireReplySync, reportReplySyncFailure, type ReplySyncFailureContext, type ReplySyncFailureReporter,
  type ReplySyncTerminalReporter } from "./reply-sync-diagnostics";
import { deliverAssistantReply } from "./assistant-reply-delivery";
import { randomUUID } from "node:crypto";
import type { AgentState } from "../../shared/agent";
import { terminalReplyNotice, type TerminalReplyNotice } from "./terminal-reply-notice";
import type { SdkResponseMessage } from "../../shared/sdk-response-message";
import type { BosagentRuntimeEvent } from "../../transport/omp-event-projector";
import { hasAssistantProgress, SdkCompleteSteps, safeProcessId, type StepOutcome } from "./complete-steps";
import { completeStepBatchPolicy, SdkProcessSync } from "./process-sync";
import type { SdkStreamBatcher } from "./stream-batcher";
import type { RuntimeEventSubscription } from "../omp/runtime-event-delivery";
import { buildActivitySnapshot, createActivityOwner, type ActivitySubmission, type CapturedAgentActivity,
  type SdkActivityDetails, type SdkActivityOwner, type SdkLiveActivitySnapshot } from "./assistant-activity-owner";

export type { CapturedAgentActivity, SdkActivityDetails, SdkActivityOwner, SdkLiveActivitySnapshot };

export type SyncedNotificationTarget = { feedId: string; parentMessageId: string; turnId: string };
export type SdkReplyTurn = { turn_id: string; input_message_id?: string };
type Delivery = { pending: Set<Promise<void>>; failed: boolean; completed: boolean; failures: Map<ReplySyncFailureReason, Set<string>> };
type Session = {
  feedId: string;
  parent: Promise<string>;
  runId?: string | null;
  generation?: number;
  turnId?: string;
  parentMessageId?: string;
  runRef?: string;
  activityScope?: string | null;
  activityIndex?: number;
  activityTokens?: Map<CapturedAgentActivity, ActivitySubmission>;
  delivery?: Delivery;
  steps?: SdkCompleteSteps;
  process?: SdkProcessSync;
  terminal?: boolean;
  settled?: boolean;
  pendingError?: string;
  unsubscribe?: RuntimeEventSubscription;
  retiring?: boolean;
  binding?: { feedId: string; parent: Promise<string> };
  handoff?: { previous: Session; queueId: string };
  timer?: ReturnType<typeof setTimeout>;
  tail: Promise<void>;
};

function lineage(session?: Session): Session[] {
  const result: Session[] = [];
  for (let current = session; current; current = current.handoff?.previous) result.push(current);
  return result;
}

/** Owns one SDK parent/turn lifetime. Final text never enters a streaming buffer. */
export class SdkAssistantSync {
  private readonly sessions = new Map<string, Session>();
  private readonly pending = new Map<string, Set<Promise<void>>>();
  private readonly processPending = new Map<string, Set<Promise<void>>>();
  private closed = false;

  constructor(
    private readonly streams: SdkStreamBatcher,
    private readonly failed: ReplySyncFailureReporter,
    private readonly options: { processMessages?: boolean; activityScope?(): string | null; changed?(sessionId: string): void;
      replyTurnChanged?(sessionId: string): void; terminalResult?: ReplySyncTerminalReporter } = {},
  ) {}

  bind(sessionId: string, feedId: string, parent: Promise<string>): void {
    void parent.catch(() => undefined);
    const previous = this.sessions.get(sessionId);
    if (previous?.steps && !previous.terminal && previous.feedId === feedId) {
      previous.binding = { feedId, parent };
      return;
    }
    if (previous) this.retire(sessionId, previous);
    this.sessions.set(sessionId, { feedId, parent, tail: Promise.resolve() });
  }

  connect(
    sessionId: string,
    runId: string | null | undefined,
    subscribe: (listener: (event: BosagentRuntimeEvent) => void) => RuntimeEventSubscription,
    generation?: number,
    processMessages = this.options.processMessages === true,
    queueId?: string,
  ): string | undefined {
    const previous = this.sessions.get(sessionId);
    if (!previous) return;
    const binding = previous.binding ?? previous;
    // A new object also fences callbacks captured by an old subscription when
    // native provenance is absent or the runtime reuses a run ID.
    const session: Session = { feedId: binding.feedId, parent: binding.parent,
      runId, generation, turnId: randomUUID(), tail: Promise.resolve(),
      runRef: runId && safeProcessId(runId) ? runId : randomUUID(),
      activityScope: this.options.activityScope?.(), activityIndex: 0,
      delivery: { pending: new Set(), failed: false, completed: false, failures: new Map() } };
    // SDK admission precedes native steering. Keep the original operation owner
    // until the runtime consumes this exact input, including its aborting tools.
    if (queueId && previous.binding && previous.steps && !previous.terminal &&
        runId && previous.runId === runId && previous.generation === generation && previous.feedId === binding.feedId)
      session.handoff = { previous, queueId };
    this.sessions.set(sessionId, session);
    const failure = (reason: ReplySyncFailureReason, detail?: ReplySyncFailureContext) => this.reportFailure(sessionId, session, reason, detail);
    if (processMessages) session.process = new SdkProcessSync({ streams: this.streams,
      feedId: session.feedId, parent: session.parent, turnId: session.turnId!, deferSettlement: true,
      runRef: session.runRef!, failure });
    session.steps = session.process?.steps ?? new SdkCompleteSteps(session.turnId!, () => failure("sync_content_conflict"));
    try { session.unsubscribe = subscribe(event => this.receive(sessionId, session, event)); }
    catch (error) { this.sessions.set(sessionId, previous); throw error; }
    previous.binding = undefined;
    if (session.handoff) previous.unsubscribe?.();
    else this.retire(sessionId, previous);
    this.options.replyTurnChanged?.(sessionId);
    void session.parent.then(parent => {
      if (this.closed || this.sessions.get(sessionId) !== session || !parent) return;
      session.parentMessageId = parent;
      this.options.replyTurnChanged?.(sessionId);
    }, () => undefined);
    return session.turnId;
  }

  replyTurn(state: AgentState): SdkReplyTurn | undefined {
    const session = state.sessionId ? this.sessions.get(state.sessionId) : undefined;
    if (!session?.turnId || session.generation !== state.generation) return;
    if (state.busy ? session.runId !== state.runId : !session.terminal && !session.settled) return;
    return session.parentMessageId ? {turn_id: session.turnId, input_message_id: session.parentMessageId}
      : {turn_id: session.turnId};
  }

  /** Acquire once at accepted child start. The closure deliberately retains this
   * turn, even after settlement/rebinding; never resolve a terminal via sessions. */
  activityOwner(sessionId: string, runId: string): SdkActivityOwner | null {
    const session = lineage(this.sessions.get(sessionId)).at(-1);
    return createActivityOwner({
      session, runId, closed: () => this.closed, currentScope: () => this.options.activityScope?.(),
      streams: this.streams, notify: () => this.notifyActivity(sessionId),
      failure: detail => this.reportFailure(sessionId, session!, "sync_process", detail),
      track: operation => this.track(sessionId, session!, operation),
    });
  }

  /** Main-only view of this exact retained turn. Accepted wire facts become
   * visible synchronously, before SDK I/O; transport success never retires them.
   * This is not SDK history or proof that a child entry has been persisted. */
  activitySnapshot(sessionId: string, runId: string | null, generation: number): SdkLiveActivitySnapshot | null {
    const current = this.sessions.get(sessionId);
    return buildActivitySnapshot({
      current, session: lineage(current).at(-1), runId, generation,
      closed: this.closed, currentScope: this.options.activityScope?.(),
    });
  }

  /** Projection can report a terminal before the final Host snapshot is delivered. */
  observe(state: AgentState): void {
    if (!state.sessionId) return;
    const root = this.sessions.get(state.sessionId);
    const session = lineage(root).at(-1);
    if (!session || (session.generation !== undefined && session.generation !== state.generation)) return;
    session.process?.observe(state);
    if (state.status === "settled") { session.settled = true; return; }
    if (session.terminal || session.settled || (state.status !== "stopped" && state.status !== "failed")) return;
    session.steps?.updateCandidate(state.text);
    this.finish(state.sessionId, root!, state.status === "failed" ? "failed" : "stopped", state);
  }

  /** Shutdown is explicit; ordinary persistence waits never close active steps. */
  async close(): Promise<void> {
    this.closed = true;
    for (const [id, session] of this.sessions) this.retire(id, session, "interrupted");
    await this.flushStopped();
  }

  async flushStopped(sessionId?: string, includeProcess = true): Promise<void> {
    const list = (map: Map<string, Set<Promise<void>>>) =>
      sessionId ? [...(map.get(sessionId) ?? [])] : [...map.values()].flatMap(items => [...items]);
    const seen = new Set<Promise<void>>();
    for (;;) {
      const sessions = (sessionId ? [this.sessions.get(sessionId)] : [...this.sessions.values()]).flatMap(lineage);
      const waits = [
        ...list(this.pending),
        ...sessions.flatMap(session => session ? [session.tail] : []),
        ...(includeProcess ? [...list(this.processPending), ...sessions.flatMap(s => s?.process ? [s.process.flush()] : [])] : []),
      ].filter(item => !seen.has(item));
      if (!waits.length) break;
      for (const item of waits) seen.add(item);
      await Promise.all(waits);
    }
  }

  /** Capture a turn and wait only for that turn's actual SDK submissions. */
  async notificationTarget(sessionId: string, runId: string, generation: number): Promise<SyncedNotificationTarget | null> {
    const session = this.sessions.get(sessionId);
    if (!session || session.handoff || session.runId !== runId || session.generation !== generation || !session.delivery) return null;
    if (session.settled && !session.steps?.awaitingMessageEnd)
      this.finish(sessionId, session, session.pendingError ? "failed" : "completed", undefined, session.pendingError);
    const delivery = session.delivery;
    while (delivery.pending.size) await Promise.all([...delivery.pending]);
    await session.process?.flush();
    const parentMessageId = await session.parent.catch(() => "");
    if (this.sessions.get(sessionId) !== session || session.binding || !delivery.completed || delivery.failed || !parentMessageId) return null;
    return { feedId: session.feedId, parentMessageId, turnId: session.turnId! };
  }

  private receive(sessionId: string, session: Session, event: BosagentRuntimeEvent): void {
    if ((!lineage(this.sessions.get(sessionId)).includes(session) && !session.retiring) || event.sessionId !== sessionId || session.terminal) return;
    const runId = event.origin?.source?.runId;
    if (session.runId && runId && runId !== session.runId) return;
    if (session.handoff) {
      const { previous, queueId } = session.handoff;
      if (event.type === "runtime.message" && event.role === "user" && event.origin?.inputCause?.queueId === queueId) {
        session.handoff = undefined;
        this.retire(sessionId, previous, previous.process ? "interrupted" : "unknown");
      } else {
        this.receive(sessionId, previous, event);
        return;
      }
    }
    if (session.process) session.process.receive(event);
    else session.steps?.receive(event);
    if (event.type === "runtime.message" && event.role === "assistant" && event.stopReason === "error") {
      session.pendingError = event.error ?? session.pendingError ?? "本轮执行失败。";
    } else if (hasAssistantProgress(event)) {
      session.pendingError = undefined;
    }
    if (event.type === "runtime.settled") session.settled = true;
    if (event.type === "runtime.status" && event.status === "interrupted") {
      this.finish(sessionId, session, event.reason === "user_stop" ? "stopped" : "interrupted", undefined, event.message);
    } else if (event.type === "runtime.prompt-result" && event.status === "error") {
      if (event.sessionSettled === false) session.pendingError = event.error ?? session.pendingError ?? "本轮执行失败。";
      else this.finish(sessionId, session, "failed", undefined, event.error ?? session.pendingError);
    } else if (event.type === "runtime.prompt-result" && event.status === "aborted" && event.sessionSettled !== false) {
      this.finish(sessionId, session, "stopped");
    } else if (session.settled && !session.steps?.awaitingMessageEnd) {
      this.finish(sessionId, session, session.pendingError ? "failed" : "completed", undefined, session.pendingError);
    } else if (!session.process) this.scheduleText(sessionId, session);
    // Main publishes after this update; only newly accepted facts notify here.
  }

  private notifyActivity(sessionId: string): void {
    try { this.options.changed?.(sessionId); } catch { /* Presentation cannot interrupt execution or persistence. */ }
  }

  private scheduleText(sessionId: string, session: Session): void {
    if (session.timer || session.terminal) return;
    session.timer = setTimeout(() => {
      session.timer = undefined;
      this.enqueue(sessionId, session);
      this.scheduleText(sessionId, session);
    }, completeStepBatchPolicy.intervalMs);
    session.timer.unref?.();
  }

  private finish(sessionId: string, session: Session, outcome: StepOutcome, state?: AgentState, error?: string): void {
    if (session.terminal || !session.steps) return;
    const previous = session.handoff?.previous;
    session.handoff = undefined;
    if (previous) this.retire(sessionId, previous, outcome);
    session.terminal = true;
    if (session.timer) clearTimeout(session.timer);
    session.timer = undefined;
    const candidate = session.steps.candidate;
    const final = outcome === "completed" && candidate?.outcome === "completed" ? session.steps.response(candidate) : undefined;
    if (session.process) {
      session.process.finish(outcome);
      this.trackMap(this.processPending, sessionId, session.process.flush());
    } else session.steps.finish(outcome);
    const notice = terminalReplyNotice(outcome, {
      processMessages: !!session.process, runId: session.runId, turnId: session.turnId, candidateText: candidate?.text,
    }, state, error);
    this.enqueue(sessionId, session, final, notice, true);
  }

  private enqueue(sessionId: string, session: Session, final?: SdkResponseMessage, notice?: TerminalReplyNotice, terminal = false): void {
    // Encryption eligibility still gates all thinking/tool content. The fallback
    // sends only complete ordinary-text blocks through the existing response wire.
    const responses = session.process ? [] : (session.steps?.takeCompleted() ?? [])
      .flatMap(step => step.kind === "text" ? [session.steps!.response(step)] : []);
    if (!terminal && !responses.length) return;
    const operation = session.tail.then(() => deliverAssistantReply({ streams: this.streams, target: session, responses, final, notice,
      process: terminal ? session.process : undefined,
      failure: detail => this.reportFailure(sessionId, session, "sync_reply", detail),
    })).then(outcome => {
      if (!terminal) return;
      if (session.delivery) session.delivery.completed = true;
      this.recordTerminal(sessionId, session, outcome);
    }).catch(error => {
      this.reportFailure(sessionId, session, "sync_reply", { stage: "flush", error });
      if (terminal) this.recordTerminal(sessionId, session, "not_attempted");
    });
    session.tail = operation;
    this.track(sessionId, session, operation);
  }

  private track(sessionId: string, session: Session, operation: Promise<void>): void {
    session.delivery?.pending.add(operation);
    this.trackMap(this.pending, sessionId, operation);
    void operation.finally(() => { session.delivery?.pending.delete(operation); });
  }

  private trackMap(map: Map<string, Set<Promise<void>>>, sessionId: string, operation: Promise<void>): void {
    const items = map.get(sessionId) ?? new Set<Promise<void>>();
    map.set(sessionId, items);
    items.add(operation);
    void operation.finally(() => { items.delete(operation); if (!items.size) map.delete(sessionId); });
  }

  private recordTerminal(sessionId: string, session: Session, outcome: Parameters<ReplySyncTerminalReporter>[2]): void {
    try { this.options.terminalResult?.(sessionId, session, outcome); } catch { /* Diagnostics cannot affect delivery. */ }
  }

  private retire(sessionId: string, session: Session, outcome: StepOutcome = "unknown"): void {
    if (session.retiring) return;
    const previous = session.handoff?.previous;
    session.handoff = undefined;
    if (previous) this.retire(sessionId, previous, outcome);
    const subscription = session.unsubscribe;
    subscription?.();
    session.unsubscribe = undefined;
    const drain = subscription?.drain;
    if (!drain || session.terminal) { this.finish(sessionId, session, outcome); return; }
    session.retiring = true;
    const operation = retireReplySync(drain, this.failed, sessionId, session,
      () => this.finish(sessionId, session, outcome));
    this.track(sessionId, session, operation);
  }

  private reportFailure(sessionId: string, session: Session, reason: ReplySyncFailureReason = "sync_reply", detail?: ReplySyncFailureContext): void {
    reportReplySyncFailure(this.failed, sessionId, session, reason, detail);
  }
}
