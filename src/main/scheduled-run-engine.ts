import type { AppEvent } from "../shared/agent";
import type { ScheduledRun, ScheduledTask } from "../shared/scheduled";
import { diagnosticsSessionReference } from "./diagnostics/omp-adapter";
import { ScheduledFault } from "./scheduled-primitives";
import type {
  ScheduledAgent,
  ScheduledDiagnosticContext,
  ScheduledFact,
  ScheduledFactDetail,
  ScheduledNotifications,
  ScheduledReadQueries,
  ScheduledWorkspace,
} from "./scheduled-ports";
import { deadlineRace, settleTimedOutRun } from "./scheduled-run-budget";
import {
  readScheduledRunReport,
  scheduledPromptWithReport,
} from "./scheduled-run-report";
import { scheduledQueryEvidence, ScheduledQueryFailure } from "./scheduled-query-run";

const MAX_OUTPUT_CHARS = 8_000;

/** Mutable run slot owned by the scheduler; the engine only reports progress. */
export interface ActiveRunSlot {
  sessionId: string | null;
  stopRequested: boolean;
  stopping: boolean;
  promptStarted: boolean;
  queryAbort?: AbortController;
}

/**
 * Everything the execution path needs from its owner. Keeping it explicit is
 * what lets the scheduler stay an admission and persistence concern.
 */
export interface ScheduledRunHost {
  readonly agent: ScheduledAgent;
  readonly workspace: ScheduledWorkspace;
  readonly notifications?: ScheduledNotifications;
  readonly readQueries?: ScheduledReadQueries;
  readonly runTimeoutMs: number;
  readonly stopConfirmMs: number;
  readonly waitingPollMs: number;
  isDisposed(): boolean;
  diagnosticContext(
    taskId: string,
    sourceSessionId?: string | null,
    runId?: string,
  ): ScheduledDiagnosticContext;
  scheduledFact(
    ctx: ScheduledDiagnosticContext,
    phase: ScheduledFact["phase"],
    outcome: ScheduledFact["outcome"],
    detail?: ScheduledFactDetail,
  ): void;
  notification(job: () => void): void;
  requireTask(taskId: string): ScheduledTask;
  requireProject(task: ScheduledTask): Promise<unknown>;
  /** Resolves the source conversation a follow-up run continues, or rejects. */
  followUpSession(task: ScheduledTask): Promise<string>;
  replaceRun(
    run: ScheduledRun,
    event: string,
    ctx: ScheduledDiagnosticContext,
  ): Promise<void>;
  finishTaskRun(
    taskId: string,
    run: ScheduledRun,
    ctx: ScheduledDiagnosticContext,
    sideEffect: NonNullable<ScheduledFact["sideEffect"]>,
    done: boolean,
  ): Promise<void>;
  releaseActive(taskId: string): void;
  scheduleWake(): void;
  emit(event: AppEvent): void;
}

/**
 * Runs one admitted job: create or reuse the session, dispatch the prompt,
 * enforce the execution budget, then persist the real outcome.
 */
export async function performScheduledRun(
  host: ScheduledRunHost,
  task: ScheduledTask,
  run: ScheduledRun,
  active: ActiveRunSlot,
): Promise<void> {
  host.notification(() => host.notifications?.runStarted?.(run.id));
  let ctx = host.diagnosticContext(task.id, task.sourceSessionId, run.id);
  let executionReturned = false;
  let promptInvoked = false;
  let finishAttempted = false;
  const checkCancelled = () => {
    if (host.isDisposed() || active.stopRequested)
      throw new ScheduledFault("request_cancelled");
  };
  try {
    checkCancelled();
    let evidence = "";
    if (task.createdByTool?.summary.readQuery) {
      const query = new AbortController();
      active.queryAbort = query;
      try {
        evidence = await scheduledQueryEvidence(task, host.readQueries, query.signal);
      } finally {
        active.queryAbort = undefined;
        checkCancelled();
      }
    }
    let sessionId: string;
    if (task.mode === "followUp") {
      // Follow-up runs continue the source conversation, so every turn reads the
      // latest context and the task never owns a conversation of its own
      // (optimization spec 7.1).
      sessionId = await host.followUpSession(task);
    } else {
      const manager = await host.workspace.createScheduledSession(
        task.cwd,
        `${task.name} · ${new Date(run.scheduledFor).toLocaleString()}`,
        !task.project,
      );
      sessionId = manager.getSessionId();
    }
    run.sessionId = sessionId;
    active.sessionId = run.sessionId;
    ctx = {
      ...ctx,
      scope: {
        ...ctx.scope,
        sessionId: diagnosticsSessionReference(run.sessionId),
      },
    };
    host.scheduledFact(ctx, "session_created", "succeeded", {
      sideEffect: "session_created",
    });
    host.emit({
      type: "workspaceChanged",
      sessionId: run.sessionId,
      generation: 0,
    });
    await host.replaceRun(run, "run_session_created", ctx);
    checkCancelled();
    await host.requireProject(host.requireTask(task.id));
    checkCancelled();
    host.notification(() =>
      host.notifications?.registerSession(run.sessionId!, task.id, run.id),
    );
    active.promptStarted = true;
    host.scheduledFact(ctx, "dispatched", "started", {
      sideEffect: "session_created",
    });
    promptInvoked = true;
    const started = host.agent.startScheduledPrompt(
      run.sessionId,
      scheduledPromptWithReport(evidence ? `${task.prompt}\n\n${evidence}` : task.prompt, task.stopCondition),
      { jobId: run.id, keepSession: task.mode === "followUp" },
    );
    host.scheduledFact(ctx, "dispatched", "succeeded", {
      sideEffect: "prompt_invoked",
    });
    // A run waiting for the user is not a run that failed: poll the session and
    // report the phase while the prompt is outstanding (PRD 9).
    const waiting = host.agent.scheduledSessionState
      ? setInterval(() => {
          void host.agent
            .scheduledSessionState!(run.sessionId!)
            .then((state) => {
              const next =
                state.phase === "waiting_input" ? "waiting" : "running";
              if (run.status === next || run.status === "stopping") return;
              run.status = next;
              void host.replaceRun(run, "run_progress", ctx).catch(() => {});
            })
            .catch(() => {});
        }, host.waitingPollMs)
      : null;
    // The budget covers active execution only: it starts once the prompt is
    // dispatched, so session creation and queueing never consume it.
    const observed = await deadlineRace(started.done, host.runTimeoutMs).finally(
      () => {
        if (waiting) clearInterval(waiting);
      },
    );
    if (!observed) {
      active.stopping = true;
      host.emit({ type: "scheduledTasksChanged" });
      host.scheduledFact(ctx, "cancel", "started", {
        sideEffect: "prompt_invoked",
        reasonCode: "run_timeout",
      });
      const timedOut = await settleTimedOutRun({
        sessionId: run.sessionId,
        done: started.done,
        ...(host.agent.stopScheduledPrompt
          ? { stop: (id: string) => host.agent.stopScheduledPrompt!(id) }
          : {}),
        graceMs: host.stopConfirmMs,
        timeoutMs: host.runTimeoutMs,
        maxOutputChars: MAX_OUTPUT_CHARS,
      });
      run.status = timedOut.status;
      run.endedAt = new Date().toISOString();
      run.error = timedOut.error;
      run.errorCode =
        timedOut.status === "failed" ? "run_timeout" : "outcome_unknown";
      run.output = timedOut.output;
      run.outputTruncated = timedOut.outputTruncated;
      run.cursor = timedOut.cursor;
      host.scheduledFact(
        ctx,
        "completed",
        timedOut.status === "failed" ? "timeout" : "outcome_unknown",
        { sideEffect: "prompt_invoked", reasonCode: "run_timeout" },
      );
      finishAttempted = true;
      // A timeout is never a successful completion, even if partial output
      // happens to contain a `done` observation.
      await host.finishTaskRun(task.id, run, ctx, "prompt_invoked", false);
      return;
    }
    const result = observed.value;
    executionReturned = true;
    const observation = readScheduledRunReport(result.output, result.report);
    const hasText = Boolean(result.output.trim() || result.report);
    const emptyResult = result.status === "settled" && !(evidence ? observation.output.trim() : hasText);
    const succeeded = result.status === "settled" && !emptyResult;
    const outcome =
      succeeded
        ? "succeeded"
        : result.status === "stopped"
          ? "cancelled"
          : "failed";
    const responseShape = hasText ? "text" : result.hasToolCalls ? "tools_without_text"
      : result.hasThinking ? "thinking_only" : result.hasToolCalls === false && result.hasThinking === false ? "empty" : undefined;
    const responseFact: ScheduledFactDetail = {
      sideEffect: "execution_returned",
      ...(outcome === "failed" ? { reasonCode: emptyResult ? "empty_result" : "execution_failed" } : {}),
    };
    host.scheduledFact(ctx, "response_received", outcome, { ...responseFact, ...(responseShape ? { responseShape } : {}) });
    host.scheduledFact(ctx, "completed", outcome, responseFact);
    run.status =
      succeeded
        ? "succeeded"
        : result.status === "stopped"
          ? host.isDisposed()
            ? "interrupted"
            : "stopped"
          : "failed";
    run.endedAt = new Date().toISOString();
    run.error =
      run.status === "failed"
        ? emptyResult
          ? "模型没有返回有效结果，请查看会话后再决定是否重新执行。"
          : "定时任务的 OMP 会话未成功完成，请查看会话状态。"
        : null;
    run.errorCode =
      run.status === "failed"
        ? emptyResult ? "empty_result" : "execution_failed"
        : run.status === "stopped"
          ? "stopped_by_user"
          : run.status === "interrupted"
            ? "app_restarted"
            : null;
    run.output = observation.output.slice(-MAX_OUTPUT_CHARS) || null;
    run.outputTruncated = observation.output.length > MAX_OUTPUT_CHARS;
    run.cursor = observation.report?.cursor ?? null;
    finishAttempted = true;
    await host.finishTaskRun(
      task.id,
      run,
      ctx,
      "execution_returned",
      succeeded && observation.report?.done === true,
    );
  } catch (error) {
    if (finishAttempted) return; // A failed authoritative save is not a new execution failure.
    const sideEffect = executionReturned
      ? "execution_returned"
      : promptInvoked
        ? "prompt_invoked"
        : run.sessionId
          ? "session_created"
          : "none";
    const cancelled =
      error instanceof ScheduledFault &&
      error.detail.code === "request_cancelled";
    const diagnosticOutcome = cancelled
      ? "cancelled"
      : promptInvoked
        ? "outcome_unknown"
        : "failed";
    const reasonCode = cancelled
      ? host.isDisposed()
        ? "disposed"
        : "request_cancelled"
      : promptInvoked
        ? "execution_outcome_unknown"
        : error instanceof ScheduledQueryFailure ? "query_failed" : "execution_failed";
    if (promptInvoked && !executionReturned)
      host.scheduledFact(ctx, "response_received", diagnosticOutcome, {
        sideEffect,
        reasonCode,
      });
    host.scheduledFact(ctx, "completed", diagnosticOutcome, {
      sideEffect,
      reasonCode,
    });
    run.status =
      error instanceof ScheduledFault &&
      error.detail.code === "request_cancelled"
        ? host.isDisposed()
          ? "interrupted"
          : "stopped"
        : "failed";
    run.endedAt = new Date().toISOString();
    const sourceGone =
      error instanceof ScheduledFault &&
      error.detail.fields.mode === "follow_up_source_unavailable";
    run.error =
      run.status === "failed"
        ? error instanceof ScheduledQueryFailure
          ? "定时查询失败。请检查绑定的工具和连接，确认查询可用后重试。"
          : sourceGone
          ? "来源对话已不可用，请复制该任务后重新创建。"
          : "定时任务执行失败，请检查模型连接、工作目录和 OMP 会话状态。"
        : null;
    if (error instanceof ScheduledQueryFailure) run.errorCode = "query_failed";
    await host
      .finishTaskRun(task.id, run, ctx, sideEffect, false)
      .catch(() => undefined);
  } finally {
    host.notification(() => host.notifications?.runReleased?.(run.id));
    if (run.sessionId)
      host.notification(() =>
        host.notifications?.releaseSession(run.sessionId!, run.id),
      );
    host.releaseActive(task.id);
    host.emit({ type: "scheduledTasksChanged" });
    host.scheduleWake();
  }
}
