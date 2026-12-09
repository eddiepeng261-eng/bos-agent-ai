import { withCommandRecord, type CommandCommit } from "./scheduled-command-commit";
import { scheduledTaskView } from "./scheduled-task-view";
import { updateAdmission } from "./updates/admission";
import { randomUUID } from "node:crypto";
import type { AppEvent } from "../shared/agent";
import { SerialQueue } from "../shared/serial-queue";
import {
  scheduledTaskCommandSchema,
  type ScheduledRun,
  type ScheduledSnapshot,
  type ScheduledTask,
  type ScheduledTaskCommand,
  validateScheduledDraft,
  type ScheduledProjectOption,
  type ScheduledError,
  type ScheduledTaskResult,
  scheduledToolParamsSchema,
  type ScheduledToolParams,
  type ScheduledToolSummary,
} from "../shared/scheduled";
import { previewSchedule } from "../shared/schedule-rules";
import {
  ScheduledFault,
  appendScheduledTask,
  newSkippedRun,
  endedSnapshot,
  newStartedRun,
  newScheduledTask,
  nextCheckpoint,
  settledRunStatus,
  nextFailureStreak,
  pcBindingSnapshot,
  nextRunAt,
  wakeDelayMs,
  nextTaskVersion,
  sameScheduledProject,
  scheduledCommandHash,
  scheduledParamsHash,
  type SkippedRunCode,
} from "./scheduled-primitives";
import {
  DEFAULT_RUN_TIMEOUT_MS,
  DEFAULT_STOP_CONFIRM_MS,
  DEFAULT_WAITING_POLL_MS,
  type ScheduledRunLimits,
} from "./scheduled-run-budget";
import {
  type ScheduledAgent,
  type ScheduledDiagnosticContext,
  type ScheduledFact,
  type ScheduledFactDetail,
  type ScheduledReadQueries,
  type ScheduledNotifications,
  type ScheduledWorkspace,
} from "./scheduled-ports";
import { ScheduledTaskStore } from "./scheduled-task-store";
import {
  requireScheduledProject,
  followUpScheduledSession,
  resolveScheduledDraft,
} from "./scheduled-draft";
import {
  performScheduledRun,
  type ScheduledRunHost,
} from "./scheduled-run-engine";
import { ScheduledDeferrals } from "./scheduled-deferral";
import { loadHostIdentity } from "./host-identity";
import {
  admittedSnapshot,
  cancelledSnapshot,
  decideMisfire,
  skippedSnapshot,
} from "./scheduled-occurrence";
import type { DiagnosticsScope } from "../shared/diagnostics";
import { diagnosticsReference, diagnosticsSessionReference } from "./diagnostics/omp-adapter";

/**
 * A trigger that cannot start yet waits this long for its blocker to clear.
 * Follow-up checks delay at most five minutes past their due time (spec 7.1).
 */
const DEFER_WINDOW_MS = 300_000;

/** Owns time-based admission; every actual model turn still runs via AgentService. */
export class ScheduledTaskService {
  private readonly store: ScheduledTaskStore;
  private readonly commands = new SerialQueue();
  private readonly writes = new SerialQueue();
  private snapshot: ScheduledSnapshot = {
    version: 2,
    tasks: [],
    runs: [],
    deletions: [],
    toolCommits: [],
    commands: [],
  };
  private initialization: Promise<void> | null = null;
  private projectUnsubscribe: (() => void) | null = null;
  private projects: ScheduledProjectOption[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private ticking = false;
  private activeTasks = new Map<
    string,
    {
      runId: string;
      sessionId: string | null;
      stopRequested: boolean;
      stopping: boolean;
      promptStarted: boolean;
      queryAbort?: AbortController;
      done: Promise<void>;
    }
  >();
  private disposed = false;
  private retryAfter = 0;
  private readonly runTimeoutMs: number;
  private readonly stopConfirmMs: number;
  private readonly deferWindowMs: number;
  private readonly deferrals: ScheduledDeferrals;
  private readonly runHost: ScheduledRunHost;
  /** Installation that owns this data directory. */
  private readonly pcId: string;

  constructor(
    agentDir: string,
    private readonly workspace: ScheduledWorkspace,
    private readonly agent: ScheduledAgent,
    private readonly emit: (event: AppEvent) => void,
    private readonly notifications?: ScheduledNotifications,
    limits: ScheduledRunLimits = {},
    readQueries?: ScheduledReadQueries,
  ) {
    this.store = new ScheduledTaskStore(agentDir);
    this.pcId = loadHostIdentity(agentDir);
    this.runTimeoutMs = limits.runTimeoutMs ?? DEFAULT_RUN_TIMEOUT_MS;
    this.stopConfirmMs = limits.stopConfirmMs ?? DEFAULT_STOP_CONFIRM_MS;
    this.deferWindowMs = limits.deferWindowMs ?? DEFER_WINDOW_MS;
    this.deferrals = new ScheduledDeferrals({
      deferWindowMs: this.deferWindowMs,
      isActive: (taskId) => this.activeTasks.has(taskId),
      isSourceBusy: (task) => this.sourceBusy(task),
      findTask: (taskId) => this.snapshot.tasks.find((task) => task.id === taskId),
      recordSkip: (task, scheduledFor, reason) => this.recordSkipped(task, scheduledFor, reason),
      recordCancelled: (task, scheduledFor, reason) =>
        this.recordCancelled(task, scheduledFor, reason),
      admit: async (task, scheduledFor) => {
        await this.admit(task, scheduledFor, "scheduled");
      },
      recordHold: (task, reasonCode) =>
        this.scheduledFact(
          this.diagnosticContext(task.id, task.sourceSessionId),
          "admission",
          "started",
          { reasonCode, sideEffect: "none" },
        ),
    });
    this.runHost = {
      agent: this.agent,
      workspace: this.workspace,
      notifications: this.notifications,
      readQueries,
      runTimeoutMs: this.runTimeoutMs,
      stopConfirmMs: this.stopConfirmMs,
      waitingPollMs: limits.waitingPollMs ?? DEFAULT_WAITING_POLL_MS,
      isDisposed: () => this.disposed,
      diagnosticContext: (taskId, sourceSessionId, runId) =>
        this.diagnosticContext(taskId, sourceSessionId, runId),
      scheduledFact: (ctx, phase, outcome, detail) =>
        this.scheduledFact(ctx, phase, outcome, detail),
      notification: (job) => this.notification(job),
      requireTask: (taskId) => this.requireTask(taskId),
      requireProject: (task) => this.requireProject(task),
      followUpSession: (task) => followUpScheduledSession(task, this.workspace),
      replaceRun: (run, event, ctx) => this.replaceRun(run, event, ctx),
      finishTaskRun: (taskId, run, ctx, sideEffect, done) =>
        this.finishTaskRun(taskId, run, ctx, sideEffect, done),
      releaseActive: (taskId) => this.activeTasks.delete(taskId),
      scheduleWake: () => this.scheduleWake(),
      emit: this.emit,
    };
  }

  private diagnosticContext(taskId: string, sourceSessionId?: string | null, runId?: string, scope: DiagnosticsScope = {}): ScheduledDiagnosticContext {
    return {
      scope: { ...scope, ...(sourceSessionId ? { sessionId: diagnosticsSessionReference(sourceSessionId) } : {}) },
      taskId: diagnosticsReference("scheduled-task", taskId),
      ...(runId ? { scheduledRunId: diagnosticsReference("job", runId) } : {}),
    };
  }

  private scheduledFact(ctx: ScheduledDiagnosticContext, phase: ScheduledFact["phase"], outcome: ScheduledFact["outcome"], detail: ScheduledFactDetail = {}) {
    try {
      this.notifications?.hostDiagnostics?.recordScheduled(ctx.scope, {
        taskId: ctx.taskId, ...(ctx.scheduledRunId ? { scheduledRunId: ctx.scheduledRunId } : {}),
        phase, outcome, ...detail,
      });
    } catch {
      // Observability must not change scheduling, persistence, or cancellation.
    }
  }

  private async diagnosticSave<T>(ctx: ScheduledDiagnosticContext, saveBoundary: NonNullable<ScheduledFact["saveBoundary"]>, sideEffect: NonNullable<ScheduledFact["sideEffect"]>, save: () => Promise<T>): Promise<T> {
    try {
      const result = await save();
      this.scheduledFact(ctx, "final_save", "succeeded", { saveBoundary, sideEffect });
      return result;
    } catch (error) {
      this.scheduledFact(ctx, "final_save", "failed", { saveBoundary, sideEffect, reasonCode: "final_save_failed" });
      throw error;
    }
  }

  private notification(job: () => void) {
    try {
      job();
    } catch {
      /* Delivery cannot change task execution. */
    }
  }

  initialize(): Promise<void> {
    return (this.initialization ??= this.initializeOnce());
  }

  private async initializeOnce(): Promise<void> {
    this.snapshot = await this.store.loadV2(async (source, cwd) => {
      try {
        if (source) {
          const option = await this.workspace.projectForScheduledSource(source);
          if (option.cwd === cwd) return option;
        }
        return await this.workspace.resolveScheduledProject({
          kind: "directory",
          cwd,
        });
      } catch {
        return null;
      }
    });
    this.projectUnsubscribe = this.workspace.subscribeScheduledProjects(() => {
      void this.reconcileProjects().catch(() => undefined);
    });
    await this.performProjectReconciliation();
    const bound = pcBindingSnapshot(this.snapshot, this.pcId);
    if (bound) await this.change(() => bound, "tasks_pc_bound");
    await this.writes.run(async () => {
      const now = new Date().toISOString();
      const interruptedIds = new Set<string>();
      const recoveredRunIds = new Set<string>();
      const runs = this.snapshot.runs.map((run) => {
        // A restart cuts off every in-flight run; none keeps its slot.
        if (settledRunStatus(run.status) !== null) return run;
        interruptedIds.add(run.taskId);
        recoveredRunIds.add(run.id);
        return {
          ...run,
          status: "interrupted" as const,
          endedAt: now,
          error:
            "应用关闭或运行环境重启时任务仍在执行；为避免重复副作用，没有自动重跑。",
          errorCode: "app_restarted",
        };
      });
      if (interruptedIds.size) {
        const recoveryContexts = runs.filter(run => recoveredRunIds.has(run.id)).map(run => {
          const ctx = this.diagnosticContext(run.taskId, run.sessionId, run.id);
          this.scheduledFact(ctx, "recovery", "started");
          return ctx;
        });
        this.snapshot = {
          ...this.snapshot,
          tasks: this.snapshot.tasks.map((task) =>
            interruptedIds.has(task.id)
              ? {
                  ...task,
                  lastRunAt: now,
                  lastRunStatus: "interrupted" as const,
                }
              : task,
          ),
          runs,
        };
        await this.persist("runs_interrupted_on_startup", undefined, recoveryContexts);
        for (const ctx of recoveryContexts) this.scheduledFact(ctx, "recovery", "recovered");
        for (const run of runs)
          if (recoveredRunIds.has(run.id)) {
            const task = this.snapshot.tasks.find(
              (task) => task.id === run.taskId,
            );
            if (task)
              this.notification(() =>
                this.notifications?.committed({
                  task,
                  run,
                  policy: task.notificationPolicy,
                  reason: "startupInterrupted",
                }),
              );
          }
      }
    });
    await this.runDueTasks();
    this.scheduleWake();
  }

  async clearHistory(operation?: () => Promise<void>): Promise<void> {
    await this.initialize();
    await this.commands.run(async () => {
      if (this.activeTasks.size || this.snapshot.runs.some(run => run.status === "running"))
        throw new Error("仍有任务未结束，请先停止任务后重试");
      await this.writes.run(async () => {
        this.snapshot = await this.store.saveV2({
          ...this.snapshot, runs: [], deletions: [],
          tasks: this.snapshot.tasks.map(task => ({ ...task, lastRunAt: null, lastRunStatus: null, checkpoint: null })),
        });
        await this.store.clearRunEvents();
      });
      this.emit({ type: "scheduledTasksChanged" });
      await operation?.();
    });
  }

  async execute(
    raw: ScheduledTaskCommand,
    authorize?: (tasks: readonly ScheduledTask[]) => Promise<void>,
    options?: { validated?: boolean },
  ): Promise<ScheduledTaskResult> {
    await this.initialize();
    let command: ScheduledTaskCommand;
    if (options?.validated) {
      command = raw;
    } else {
      const parsed = scheduledTaskCommandSchema.safeParse(raw);
      if (!parsed.success) {
        const fields: ScheduledError["fields"] = {};
        for (const issue of parsed.error.issues) {
          const key = issue.path[0];
          if (
            key === "name" ||
            key === "prompt" ||
            key === "project" ||
            key === "schedule"
          )
            fields[key] = "invalid";
        }
        return this.result({
          action: typeof raw?.action === "string" ? raw.action : "invalid",
          error: { code: "validation_failed", fields },
        });
      }
      command = parsed.data;
    }
    if (command.action === "stopRun") return this.executeStop(command, authorize);
    return this.commands.run(async () => {
      const operation: NonNullable<ScheduledTaskResult["operation"]> = {
        action: command.action,
      };
      const requestId =
        "requestId" in command ? command.requestId : undefined;
      const paramsHash = requestId ? scheduledCommandHash(command) : null;
      if (requestId && paramsHash) {
        const existing = this.snapshot.commands.find(
          (record) => record.requestId === requestId,
        );
        if (existing) {
          if (existing.paramsHash !== paramsHash)
            return this.result({
              action: command.action,
              error: { code: "request_conflict", fields: {} },
            });
          return this.result(existing.operation);
        }
      }
      const commit: CommandCommit | undefined =
        requestId && paramsHash
          ? {
              requestId,
              paramsHash,
              ...("expectedVersion" in command &&
              command.expectedVersion !== undefined
                ? { expectedVersion: command.expectedVersion }
                : {}),
              operation,
              createdAt: new Date().toISOString(),
            }
          : undefined;
      try {
        await authorize?.(this.snapshot.tasks);
        if (command.action === "list") {
          await this.performProjectReconciliation();
          return this.result();
        }
        if (this.disposed) throw new ScheduledFault("operation_failed");
        if (command.action === "create")
          operation.taskId = await this.create(command, operation, commit);
        else if (command.action === "update") {
          operation.taskId = command.taskId;
          await this.update(command, commit);
        } else if (command.action === "preview") {
          const { draft } = await this.resolveDraft(command);
          operation.preview = previewSchedule(draft.schedule, Date.now());
        } else if (command.action === "setEnabled") {
          operation.taskId = command.taskId;
          await this.setEnabled(command, commit);
        } else if (command.action === "delete")
          operation.deleteId = await this.delete(
            command.taskId,
            operation,
            commit,
          );
        else if (command.action === "undoDelete")
          operation.taskId = await this.undoDelete(
            command.deleteId,
            operation,
            commit,
          );
        else if (command.action === "runNow") {
          const task = this.requireTask(command.taskId);
          operation.taskId = command.taskId;
          await this.admit(
            task,
            new Date().toISOString(),
            "manual",
            null,
            commit,
          );
        } else if (command.action === "retryRun") {
          const run = this.snapshot.runs.find(
            (item) =>
              item.id === command.runId &&
              item.taskId === command.taskId &&
              item.status === "failed",
          );
          if (!run) throw new ScheduledFault("run_unavailable");
          operation.taskId = command.taskId;
          await this.admit(
            this.requireTask(command.taskId),
            new Date().toISOString(),
            "retry",
            run.id,
            commit,
          );
        } else throw new ScheduledFault("operation_failed");
      } catch (error) {
        operation.error =
          error instanceof ScheduledFault
            ? error.detail
            : { code: "storage_failed", fields: {} };
        if (command.action === "create" || command.action === "undoDelete")
          delete operation.taskId;
        if (command.action === "delete") delete operation.deleteId;
        if (commit && !this.disposed)
          await this.recordCommand(commit).catch(() => undefined);
      }
      this.scheduleWake();
      return this.result(operation);
    });
  }

  async recoverFromTool(
    sourceSessionId: string,
    toolCallId: string,
    raw: ScheduledToolParams,
  ): Promise<ScheduledToolSummary> {
    await this.initialize();
    const hash = scheduledParamsHash(raw);
    const commit = this.findToolCommit(sourceSessionId, toolCallId);
    if (!commit) throw new ScheduledFault("not_found");
    if (commit.paramsHash !== hash)
      throw new ScheduledFault("request_conflict");
    return commit.summary;
  }

  private findToolCommit(source: string, call: string) {
    return (
      this.snapshot.toolCommits.find(
        (commit) =>
          commit.sourceSessionId === source && commit.toolCallId === call,
      ) ??
      [
        ...this.snapshot.tasks,
        ...this.snapshot.deletions.map((deletion) => deletion.task),
      ]
        .map((task) => task.createdByTool)
        .find(
          (commit) =>
            commit?.sourceSessionId === source && commit.toolCallId === call,
        ) ??
      null
    );
  }

  async createFromTool({
    sourceSessionId,
    toolCallId,
    params: raw,
    signal,
    approvedProject,
    diagnosticsScope,
    approvedReadBinding,
  }: {
    sourceSessionId: string;
    toolCallId: string;
    params: ScheduledToolParams;
    signal: AbortSignal;
    approvedProject: ScheduledProjectOption;
    diagnosticsScope?: Readonly<DiagnosticsScope>;
    approvedReadBinding?: string;
  }): Promise<ScheduledToolSummary> {
    const sourceScope: DiagnosticsScope = { ...diagnosticsScope, sessionId: diagnosticsSessionReference(sourceSessionId) };
    await this.initialize();
    return this.commands.run(async () => {
      const params = scheduledToolParamsSchema.parse(raw),
        paramsHash = scheduledParamsHash(params);
      const existing = this.findToolCommit(sourceSessionId, toolCallId);
      if (existing) {
        if (existing.paramsHash !== paramsHash)
          throw new ScheduledFault("request_conflict");
        return existing.summary;
      }
      if (params.readQuery && (!approvedReadBinding || params.mode === "followUp"))
        throw new ScheduledFault("validation_failed", { mode: "query_requires_approved_independent_task" });
      const check = () => {
        if (signal.aborted || this.disposed)
          throw new ScheduledFault("request_cancelled");
      };
      check();
      let current: ScheduledProjectOption;
      try {
        current =
          await this.workspace.projectForScheduledSource(sourceSessionId);
      } catch {
        throw new ScheduledFault("project_unavailable", {
          project: "unavailable",
        });
      }
      if (!sameScheduledProject(current, approvedProject))
        throw new ScheduledFault("request_conflict");
      const { draft, option, cwd } = await this.resolveDraft(
        {
          action: "create",
          ...params,
          // Conversation-created tasks continue the source discussion by default.
          mode: params.readQuery ? "independent" : params.mode ?? "followUp",
          project: current.ref,
          sourceSessionId,
        },
        undefined,
        true,
      );
      if (!option) throw new ScheduledFault("project_unavailable");
      if (!sameScheduledProject(option, approvedProject))
        throw new ScheduledFault("request_conflict");
      check();
      const now = new Date().toISOString(),
        taskId = randomUUID();
      const ctx = this.diagnosticContext(taskId, null, undefined, sourceScope);
      this.scheduledFact(ctx, "created", "started");
      const summary: ScheduledToolSummary = {
        ...params,
        mode: draft.mode ?? "followUp",
        taskId,
        projectName: option.name,
        nextRunAt: draft.enabled ? nextRunAt(draft.schedule, Date.now()) : null,
      };
      const provenance = { sourceSessionId, toolCallId, paramsHash, summary,
        ...(approvedReadBinding ? { readBinding: approvedReadBinding } : {}) };
      const task = newScheduledTask(draft, {
        id: taskId,
        cwd,
        project: option.ref,
        sourceSessionId,
        mode: draft.mode ?? "followUp",
        origin: null,
        createdByTool: provenance,
        pcId: this.pcId,
        now,
        nextRunAt: summary.nextRunAt,
      });
      await this.writes.run(async () => {
        check();
        // Freeze the approved source binding again at the authoritative commit.
        const finalProject =
          await this.workspace.projectForScheduledSource(sourceSessionId);
        if (!sameScheduledProject(finalProject, approvedProject))
          throw new ScheduledFault("request_conflict");
        const invalid = validateScheduledDraft(draft, Date.now());
        if (invalid) throw new ScheduledFault(invalid.code, invalid.fields);
        check();
        this.snapshot = await this.diagnosticSave(ctx, "create", "none", () => this.store.saveV2(
          {
            ...this.snapshot,
            tasks: appendScheduledTask(this.snapshot.tasks, task),
            toolCommits: [
              ...this.snapshot.toolCommits,
              { ...provenance, taskId },
            ],
          },
          { type: "tool_task_created", taskId },
          check,
        ));
        this.scheduledFact(ctx, "created", "succeeded");
        this.emit({ type: "scheduledTasksChanged" });
      });
      this.scheduleWake();
      return summary;
    });
  }

  async reconcileProjects(): Promise<void> {
    await this.initialize();
    await this.commands.run(async () => {
      if (!this.disposed) {
        await this.performProjectReconciliation();
        this.scheduleWake();
      }
    });
  }

  private async performProjectReconciliation() {
    this.projects = await this.workspace.listScheduledProjects();
    const invalid = new Set<string>();
    for (const task of this.snapshot.tasks) {
      if (task.projectRepairRequired || !task.project) continue;
      try {
        const option = await this.workspace.resolveScheduledProject(
          task.project,
        );
        if (option.cwd !== task.cwd || !option.available) invalid.add(task.id);
      } catch {
        invalid.add(task.id);
      }
    }
    if (invalid.size)
      await this.change(
        (snapshot) => ({
          ...snapshot,
          tasks: snapshot.tasks.map((task) =>
            invalid.has(task.id)
              ? { ...task, projectRepairRequired: true, nextRunAt: null }
              : task,
          ),
        }),
        "projects_unavailable",
      );
  }

  private requireProject(task: ScheduledTask) {
    return requireScheduledProject(
      task,
      this.workspace,
      (update, event, taskId) => this.change(update, event, taskId),
    );
  }

  private resolveDraft(
    command: Extract<
      ScheduledTaskCommand,
      { action: "create" | "update" | "preview" }
    >,
    current?: ScheduledTask,
    allowFollowUp = false,
  ) {
    return resolveScheduledDraft(
      command,
      current,
      this.workspace,
      allowFollowUp,
    );
  }

  async closeForUpdate(): Promise<void> {
    this.dispose();
    await this.commands.run(async () => {});
    await this.deferrals.drain();
    await this.writes.run(async () => {});
  }

  hasActiveWork(): boolean { return this.ticking || this.activeTasks.size > 0; }

  dispose(): void {
    this.disposed = true;
    this.projectUnsubscribe?.();
    this.projectUnsubscribe = null;
    for (const active of this.activeTasks.values()) {
      active.queryAbort?.abort();
      if (active.sessionId && active.promptStarted)
        void this.agent
          .stopScheduledPrompt?.(active.sessionId)
          .catch(() => undefined);
    }
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private async create(
    command: Extract<ScheduledTaskCommand, { action: "create" }>,
    operation: NonNullable<ScheduledTaskResult["operation"]>,
    commit?: CommandCommit,
  ) {
    const sourceScope: DiagnosticsScope = command.sourceSessionId ? { sessionId: diagnosticsSessionReference(command.sourceSessionId) } : {};
    const { draft, cwd } = await this.resolveDraft(command);
    const now = new Date().toISOString();
    const task = newScheduledTask(draft, {
      id: randomUUID(),
      cwd,
      project: draft.project,
      sourceSessionId: draft.sourceSessionId ?? null,
      mode: draft.mode ?? "independent",
      origin: command.origin ?? null,
      createdByTool: null,
      pcId: this.pcId,
      now,
      nextRunAt: draft.enabled ? nextRunAt(draft.schedule, Date.now()) : null,
    });
    operation.taskId = task.id;
    const ctx = this.diagnosticContext(task.id, null, undefined, sourceScope);
    this.scheduledFact(ctx, "created", "started");
    await this.change(
      (snapshot) => ({ ...snapshot, tasks: appendScheduledTask(snapshot.tasks, task) }),
      "task_created",
      task.id,
      { ctx, boundary: "create", sideEffect: "none" },
      commit,
    );
    this.scheduledFact(ctx, "created", "succeeded");
    return task.id;
  }

  private async update(
    command: Extract<ScheduledTaskCommand, { action: "update" }>,
    commit?: CommandCommit,
  ) {
    const current = this.requireTask(command.taskId);
    if (this.activeTasks.has(current.id))
      throw new ScheduledFault("task_running");
    const version = nextTaskVersion(current, command.expectedVersion);
    const { draft, cwd } = await this.resolveDraft(command, current);
    await this.change(
      (snapshot) => ({
        ...snapshot,
        tasks: snapshot.tasks.map((task) =>
          task.id !== current.id
            ? task
            : {
                ...task,
                version,
                name: draft.name,
                prompt: draft.prompt,
                project: draft.project,
                cwd,
                sourceSessionId: draft.sourceSessionId ?? null,
                schedule: draft.schedule,
                enabled: draft.enabled,
                notificationPolicy: draft.notificationPolicy,
                misfirePolicy: draft.misfirePolicy ?? task.misfirePolicy,
                endsAt: draft.endsAt ?? null,
                stopCondition: draft.stopCondition ?? null,
                endedReason: draft.enabled ? null : task.endedReason,
                projectRepairRequired: false,
                updatedAt: new Date().toISOString(),
                nextRunAt: draft.enabled
                  ? nextRunAt(draft.schedule, Date.now())
                  : null,
                consecutiveFailures:
                  !task.enabled && draft.enabled
                    ? 0
                    : task.consecutiveFailures,
              },
        ),
      }),
      "task_updated",
      current.id,
      undefined,
      commit,
    );
  }

  private async setEnabled(
    command: Extract<ScheduledTaskCommand, { action: "setEnabled" }>,
    commit?: CommandCommit,
  ) {
    const task = this.requireTask(command.taskId);
    // A pause is not a configuration edit (A5).
    if (
      command.expectedVersion !== undefined &&
      command.expectedVersion !== task.version
    )
      throw new ScheduledFault("request_conflict");
    if (command.enabled) {
      await this.requireProject(task);
      const error = previewSchedule(task.schedule, Date.now()).error;
      if (error) throw new ScheduledFault(error.code, error.fields);
    }
    await this.change(
      (snapshot) => ({
        ...snapshot,
        tasks: snapshot.tasks.map((item) =>
          item.id !== task.id
            ? item
            : {
                ...item,
                enabled: command.enabled,
                endedReason: command.enabled ? null : item.endedReason,
                updatedAt: new Date().toISOString(),
                nextRunAt: command.enabled
                  ? nextRunAt(item.schedule, Date.now())
                  : null,
                consecutiveFailures:
                  !item.enabled && command.enabled
                    ? 0
                    : item.consecutiveFailures,
              },
        ),
      }),
      command.enabled ? "task_resumed" : "task_paused",
      task.id,
      undefined,
      commit,
    );
  }

  private async delete(
    taskId: string,
    operation: NonNullable<ScheduledTaskResult["operation"]>,
    commit?: CommandCommit,
  ) {
    if (this.activeTasks.has(taskId)) throw new ScheduledFault("task_running");
    const task = this.requireTask(taskId),
      id = randomUUID();
    operation.deleteId = id;
    await this.change(
      (snapshot) => ({
        ...snapshot,
        tasks: snapshot.tasks.filter((item) => item.id !== taskId),
        runs: snapshot.runs.filter((run) => run.taskId !== taskId),
        deletions: [
          ...snapshot.deletions,
          {
            id,
            task,
            runs: snapshot.runs.filter((run) => run.taskId === taskId),
            // 10s undo window, per the approved spec.
            expiresAt: new Date(Date.now() + 10_000).toISOString(),
            restored: false,
          },
        ],
      }),
      "task_deleted",
      taskId,
      undefined,
      commit,
    );
    return id;
  }

  private async undoDelete(
    deleteId: string,
    operation: NonNullable<ScheduledTaskResult["operation"]>,
    commit?: CommandCommit,
  ) {
    const deletion = this.snapshot.deletions.find(
      (item) => item.id === deleteId,
    );
    if (!deletion || Date.parse(deletion.expiresAt) <= Date.now())
      throw new ScheduledFault("delete_expired");
    if (deletion.restored) {
      const restored = this.requireTask(deletion.task.id);
      operation.taskId = restored.id;
      if (commit) await this.recordCommand(commit);
      return restored.id;
    }
    let projectRepairRequired = deletion.task.projectRepairRequired;
    if (deletion.task.project) {
      try {
        const option = await this.workspace.resolveScheduledProject(
          deletion.task.project,
        );
        projectRepairRequired ||=
          !option.available || option.cwd !== deletion.task.cwd;
      } catch {
        projectRepairRequired = true;
      }
    }
    if (Date.parse(deletion.expiresAt) <= Date.now())
      throw new ScheduledFault("delete_expired");
    const task = {
      ...deletion.task,
      projectRepairRequired,
      // Undo restores the task paused; the user resumes it (spec 7, M01).
      enabled: false,
      nextRunAt: null,
    };
    operation.taskId = task.id;
    await this.change(
      (snapshot) => ({
        ...snapshot,
        tasks: appendScheduledTask(snapshot.tasks, task),
        runs: [...snapshot.runs, ...deletion.runs],
        deletions: snapshot.deletions.map((item) =>
          item.id === deleteId ? { ...item, restored: true, runs: [] } : item,
        ),
      }),
      "task_restored",
      task.id,
      undefined,
      commit,
    );
    return task.id;
  }

  private async expireDeletions() {
    if (
      this.snapshot.deletions.some(
        (deletion) => Date.parse(deletion.expiresAt) <= Date.now(),
      )
    )
      await this.change(
        (snapshot) => ({
          ...snapshot,
          deletions: snapshot.deletions.filter(
            (deletion) => Date.parse(deletion.expiresAt) > Date.now(),
          ),
        }),
        "deletions_expired",
      );
  }

  private async executeStop(
    command: Extract<ScheduledTaskCommand, { action: "stopRun" }>,
    authorize?: (tasks: readonly ScheduledTask[]) => Promise<void>,
  ): Promise<ScheduledTaskResult> {
    const observedRun = this.snapshot.runs.find(run => run.taskId === command.taskId && run.id === command.runId);
    const ctx = observedRun ? this.diagnosticContext(observedRun.taskId, observedRun.sessionId, observedRun.id) : null;
    if (ctx) this.scheduledFact(ctx, "cancel", "started");
    const operation: NonNullable<ScheduledTaskResult["operation"]> = {
      action: command.action,
      taskId: command.taskId,
    };
    try {
      const active = await this.commands.run(async () => {
        await authorize?.(this.snapshot.tasks);
        const active = this.activeTasks.get(command.taskId);
        if (!active || active.runId !== command.runId)
          throw new ScheduledFault("run_unavailable");
        if (active.stopping) return null;
        active.stopRequested = true;
        active.stopping = true;
        active.queryAbort?.abort();
        this.emit({ type: "scheduledTasksChanged" });
        return active;
      });
      // No command lock while awaiting native abort/startup cleanup.
      if (active?.sessionId && active.promptStarted) {
        try {
          if (!this.agent.stopScheduledPrompt)
            throw new Error("stop unavailable");
          await this.agent.stopScheduledPrompt(active.sessionId);
        } catch {
          if (this.activeTasks.get(command.taskId) === active) {
            active.stopRequested = false;
            active.stopping = false;
            this.emit({ type: "scheduledTasksChanged" });
          }
          throw new ScheduledFault("operation_failed");
        }
      }
      // Only once accepted, and only while the run is still going (PRD 9).
      const stopping = this.snapshot.runs.find(
        (item) => item.id === command.runId,
      );
      if (stopping?.status === "running" && ctx)
        await this.replaceRun(
          { ...stopping, status: "stopping" },
          "run_stopping",
          ctx,
        );
      if (ctx) this.scheduledFact(ctx, "cancel", "succeeded");
    } catch (error) {
      if (ctx) this.scheduledFact(ctx, "cancel", "failed", { reasonCode: "operation_failed" });
      operation.error =
        error instanceof ScheduledFault
          ? error.detail
          : { code: "operation_failed", fields: {} };
    }
    return this.result(operation);
  }

  private async runDueTasks(): Promise<void> {
    return this.commands.run(async () => {
      if (this.disposed) return;
      if (this.ticking || updateAdmission.locked) return;
      this.ticking = true;
      try {
        await this.expireDeletions();
        await this.performProjectReconciliation();
        const now = Date.now();
        const ended = endedSnapshot(this.snapshot, now);
        if (ended) await this.change(() => ended, "tasks_ended");
        const due = this.snapshot.tasks.filter(
          (task) =>
            task.enabled &&
            !task.projectRepairRequired &&
            task.nextRunAt &&
            Date.parse(task.nextRunAt) <= now,
        );
        for (const task of due) {
          const scheduledFor = task.nextRunAt!;
          // An already held trigger belongs to the deferral queue until it runs.
          if (this.deferrals.has(task.id)) continue;
          if (this.activeTasks.has(task.id)) {
            await this.deferrals.hold(task, scheduledFor, "task_running");
            continue;
          }
          const misfire = decideMisfire(task, scheduledFor, now);
          if (misfire.kind !== "run") {
            await this.recordSkipped(
              task,
              scheduledFor,
              misfire.kind === "expire" ? "misfire_expired" : "misfire",
            );
            continue;
          }
          if (this.sourceBusy(task)) {
            await this.deferrals.hold(task, scheduledFor, "source_busy");
            continue;
          }
          await this.admit(task, scheduledFor, "scheduled");
        }
        await this.deferrals.drain();
      } finally {
        this.ticking = false;
      }
    });
  }

  /** A follow-up run waits for the user's turn instead of preempting it. */
  private sourceBusy(task: ScheduledTask): boolean {
    if (task.mode !== "followUp" || !task.sourceSessionId) return false;
    return this.agent.isScheduledSessionBusy?.(task.sourceSessionId) ?? false;
  }

  private async recordSkipped(
    task: ScheduledTask,
    scheduledFor: string,
    reasonCode: SkippedRunCode,
  ) {
    const now = new Date().toISOString();
    const run = newSkippedRun(task, scheduledFor, reasonCode, now);
    const ctx = this.diagnosticContext(task.id, task.sourceSessionId, run.id);
    this.scheduledFact(ctx, "admission", "skipped", { reasonCode, sideEffect: "none" });
    await this.change(
      (snapshot) =>
        skippedSnapshot(snapshot, task, scheduledFor, run, now, reasonCode === "misfire_expired"),
      "run_skipped",
      task.id,
      { ctx, boundary: "skip", sideEffect: "none" },
    );
  }

  private async admit(
    task: ScheduledTask,
    scheduledFor: string,
    trigger: "scheduled" | "manual" | "retry",
    retryOfRunId: string | null = null,
    commit?: CommandCommit,
  ) {
    updateAdmission.assertOpen();
    const admissionCtx = this.diagnosticContext(task.id, task.sourceSessionId);
    this.scheduledFact(admissionCtx, "admission", "started", { sideEffect: "none" });
    try {
      if (this.disposed) throw new ScheduledFault("operation_failed");
      if (this.activeTasks.has(task.id)) throw new ScheduledFault("task_running");
      await this.requireProject(task);
    } catch (error) {
      this.scheduledFact(admissionCtx, "admission", "failed", {
        reasonCode: this.disposed ? "disposed" : this.activeTasks.has(task.id) ? "task_running" : "project_unavailable", sideEffect: "none",
      });
      throw error;
    }
    updateAdmission.assertOpen();
    const run = newStartedRun(task, scheduledFor, trigger, retryOfRunId);
    const ctx = this.diagnosticContext(task.id, task.sourceSessionId, run.id);
    const active = {
      runId: run.id,
      sessionId: null as string | null,
      stopRequested: false,
      stopping: false,
      promptStarted: false,
      done: Promise.resolve(),
    };
    this.activeTasks.set(task.id, active);
    try {
      await this.change(
        (snapshot) =>
          admittedSnapshot(snapshot, task, scheduledFor, run, trigger),
        "run_admitted",
        task.id,
        { ctx, boundary: "admission", sideEffect: "none" },
        commit,
      );
    } catch (error) {
      this.activeTasks.delete(task.id);
      this.scheduledFact(ctx, "admission", "failed", { reasonCode: "final_save_failed", sideEffect: "none" });
      throw error;
    }
    this.scheduledFact(ctx, "admission", "succeeded", { sideEffect: "none" });
    active.done = this.performRun(task, run, active);
  }

  /** A dropped held trigger keeps a trace (PRD 9). */
  private async recordCancelled(
    task: ScheduledTask,
    scheduledFor: string,
    reason: "task_changed" | "task_paused",
  ) {
    await this.change(
      (snapshot) => cancelledSnapshot(snapshot, task, scheduledFor, reason),
      "occurrence_cancelled",
      task.id,
    );
  }

  private performRun(
    task: ScheduledTask,
    run: ScheduledRun,
    active: Parameters<typeof performScheduledRun>[3],
  ) {
    return performScheduledRun(this.runHost, task, run, active);
  }

  private async finishTaskRun(taskId: string, run: ScheduledRun, ctx: ScheduledDiagnosticContext, sideEffect: NonNullable<ScheduledFact["sideEffect"]>, done: boolean) {
    let autoPaused = false,
      changed = false;
    await this.change(
      (snapshot) => ({
        ...snapshot,
        tasks: snapshot.tasks.map((task) => {
          if (task.id !== taskId) return task;
          const { consecutiveFailures, pause } = nextFailureStreak(task, run);
          autoPaused = pause;
          const checkpoint = nextCheckpoint(task, run);
          // Only a successful run may end the plan, and only when the task
          // explicitly asked for a completion signal (design 4.3).
          const stopped =
            done && run.status === "succeeded" && Boolean(task.stopCondition);
          // A new object means this run saw something new; ending the plan is
          // always worth telling the user about.
          changed = checkpoint !== task.checkpoint || stopped;
          return {
            ...task,
            lastRunAt: run.endedAt,
            lastRunStatus: settledRunStatus(run.status),
            consecutiveFailures,
            checkpoint,
            ...(pause || stopped ? { enabled: false, nextRunAt: null } : {}),
            ...(stopped ? { endedReason: "stop_condition" as const } : {}),
          };
        }),
        runs: snapshot.runs.map((item) => (item.id === run.id ? run : item)),
      }),
      "run_finished",
      taskId,
      { ctx, boundary: "finish", sideEffect },
    );
    if (autoPaused)
      this.scheduledFact(ctx, "paused", "succeeded", { reasonCode: "consecutive_failures" });
    const task = this.snapshot.tasks.find((task) => task.id === taskId);
    const committedRun = this.snapshot.runs.find((item) => item.id === run.id);
    if (task && committedRun)
      this.notification(() =>
        this.notifications?.committed({
          task,
          run: committedRun,
          policy: task.notificationPolicy,
          reason: "finished",
          executionStarted: sideEffect === "prompt_invoked" || sideEffect === "execution_returned",
          changed,
          ...(autoPaused ? { autoPaused: true } : {}),
        }),
      );
  }

  private async replaceRun(run: ScheduledRun, event: string, ctx: ScheduledDiagnosticContext) {
    await this.change(
      (snapshot) => ({
        ...snapshot,
        runs: snapshot.runs.map((item) => (item.id === run.id ? run : item)),
      }),
      event,
      run.taskId,
      { ctx, boundary: "session", sideEffect: "session_created" },
    );
  }

  private async change(
    update: (snapshot: ScheduledSnapshot) => ScheduledSnapshot,
    event: string,
    taskId?: string,
    diagnostics?: { readonly ctx: ScheduledDiagnosticContext; readonly boundary: NonNullable<ScheduledFact["saveBoundary"]>; readonly sideEffect: NonNullable<ScheduledFact["sideEffect"]> },
    command?: CommandCommit,
  ) {
    await this.writes.run(async () => {
      const next = update(this.snapshot);
      const snapshot = command ? withCommandRecord(next, command) : next;
      const save = () => this.store.saveV2(snapshot, {
        type: event,
        ...(taskId ? { taskId } : {}),
      });
      this.snapshot = await (diagnostics
        ? this.diagnosticSave(diagnostics.ctx, diagnostics.boundary, diagnostics.sideEffect, save)
        : save());
      this.emit({ type: "scheduledTasksChanged" });
      this.notification(() => this.notifications?.targetsChanged());
    });
  }

  /** A rejected command still replays its recorded outcome on retry. */
  private async recordCommand(commit: CommandCommit) {
    await this.writes.run(async () => {
      this.snapshot = await this.store.saveV2(
        withCommandRecord(this.snapshot, commit),
        { type: "command_recorded" },
      );
    });
  }

  private async persist(event: string, taskId?: string, recoveryContexts: readonly ScheduledDiagnosticContext[] = []) {
    try {
      this.snapshot = await this.store.saveV2(this.snapshot, {
        type: event,
        ...(taskId ? { taskId } : {}),
      });
      for (const ctx of recoveryContexts) this.scheduledFact(ctx, "final_save", "succeeded", { saveBoundary: "recovery" });
    } catch (error) {
      for (const ctx of recoveryContexts) {
        this.scheduledFact(ctx, "final_save", "failed", { saveBoundary: "recovery", reasonCode: "final_save_failed" });
        this.scheduledFact(ctx, "recovery", "failed", { reasonCode: "final_save_failed" });
      }
      throw error;
    }
    this.emit({ type: "scheduledTasksChanged" });
  }

  private requireTask(taskId: string) {
    const task = this.snapshot.tasks.find((item) => item.id === taskId);
    if (!task) throw new ScheduledFault("not_found");
    return task;
  }

  private result(
    operation?: ScheduledTaskResult["operation"],
  ): ScheduledTaskResult {
    return scheduledTaskView(this.snapshot, this.projects, this.activeTasks, operation);
  }

  private scheduleWake() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.disposed) return;
    // A held trigger keeps a past due time, so poll instead of spinning at zero.
    const wait = wakeDelayMs(
      this.snapshot,
      this.retryAfter,
      this.deferrals.size ? this.deferrals.pollMs : null,
    );
    if (wait === null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.runDueTasks()
        .then(
          () => {
            this.retryAfter = 0;
          },
          () => {
            // Durable admission can recover; never spin at zero on a storage
            // fault, and never retry an already launched turn.
            this.retryAfter = Date.now() + 1_000;
          },
        )
        .finally(() => this.scheduleWake());
    }, wait);
    this.timer.unref?.();
  }
}
