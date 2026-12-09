import { createSubagentTask, updateSubagentRecord, recordSubagentEvent } from "./subagent-record-state.js";
import { associateLiveSdkEntries } from "./subagent-live-association";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { BosagentRuntimeEvent } from "../../transport/omp-event-projector.js";
import { taskIsTerminal, type OrchestrationSnapshot } from "../../shared/orchestration.js";
import { decorateSubagentState, decorateSubagentWorkspace, subagentStates } from "./subagent-presentation.js";
import { projectLiveAgentActivities } from "./live-agent-activity";
import type { AgentState } from "../../shared/agent.js";
import type { Workspace as WorkspaceSnapshot } from "../../shared/workspace.js";

import { loadSubagentRecords, persistSubagentRecords, type SubagentRecord as Record } from "./subagent-storage";
import { captureSubagentResult, readSubagentResult, selectSubagentResult, type SubagentResultAccess } from "./subagent-result-reader";
import type { ReadSubagentResult } from "../../shared/subagent-results";
import { linkSubagentSdkThread, readSubagentSdkAssociation, registerSubagentSdkAssociation, saveSubagentSdkAssociation } from "./subagent-sdk-association";
import { subagentStatus as status, subagentLifecycleEventType, subagentResumed, USER_STOP_EVENT } from "./subagent-lifecycle";
import { subagentApprovalContext, subagentApprovalTool } from "./subagent-approval";
import { resumeSubagentAttempt } from "./subagent-attempt";

export function subagentDisplayId(root: string, nativeId: string): string {
  const hash = createHash("sha256").update(root + "\0" + nativeId).digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

/** Durable presentation only. OMP owns execution, scheduling, and child cleanup. */
export class OmpSubagentProjection {
  private records: Record[] = [];
  private loaded = false;
  private queue: Promise<unknown> = Promise.resolve();
  private stops = new Map<string, Promise<void>>();
  private approvals = new Map<string, { record: Record; taskId: string }>();
  constructor(private readonly directory: string, private readonly options: SubagentResultAccess & {
    stop(root: string, child: string): Promise<void>;
    emit?(snapshot: OrchestrationSnapshot): void;
  }) {}
  private serialized<T>(task: () => Promise<T>, rollback = false): Promise<T> {
    const result = this.queue.then(async () => {
      await this.load();
      const before = rollback ? structuredClone(this.records) : undefined;
      try { return await task(); }
      catch (error) { if (before) this.records = before; throw error; }
    });
    this.queue = result.catch(() => undefined); return result;
  }
  private async load(): Promise<void> {
    if (this.loaded) return;
    this.records = await loadSubagentRecords(this.directory);
    for (const record of this.records) {
      const snapshot = record.snapshot;
      const now = new Date().toISOString();
      for (const task of snapshot.tasks) if (!taskIsTerminal(task.status)) {
        task.status = "interrupted";
        task.updatedAt = now;
        const attempt = snapshot.attempts.find(item => item.id === task.currentAttemptId);
        if (attempt && !taskIsTerminal(attempt.status)) {
          attempt.status = "interrupted";
          attempt.endedAt = now;
        }
        recordSubagentEvent(record, task.id, task.currentAttemptId, "interrupted");
      }
      for (const attempt of snapshot.attempts) if (!taskIsTerminal(attempt.status)) { attempt.status = "interrupted"; attempt.endedAt = now; }
      // Recovery is read-only: a reserved in-flight part is unverified until an
      // SDK reconcile confirms it, so the sync state must not claim streaming.
      for (const association of record.sdkAssociations)
        if (association.state === "registered" || association.state === "entry_sending" ||
          association.state === "entry_accepted" || association.state === "streaming" ||
          association.state === "sealing")
          association.state = "unknown";
      updateSubagentRecord(record);
    }
    this.loaded = true;
  }
  private async persist(): Promise<void> {
    await persistSubagentRecords(this.directory, this.records);
  }
  async readResult(command: ReadSubagentResult) {
    const target = await this.serialized(async () => selectSubagentResult(this.records, command));
    return readSubagentResult(target, command, this.options);
  }
  async registerSdkAssociation(input: Parameters<typeof registerSubagentSdkAssociation>[1]) {
    return this.serialized(async () => {
      if (!await this.options.isOwned(input.root)) return null;
      const value = registerSubagentSdkAssociation(this.records, input);
      if (value) await this.persist();
      return value ? structuredClone(value) : null;
    }, true);
  }
  async saveSdkAssociation(input: Parameters<typeof saveSubagentSdkAssociation>[1]) {
    return this.serialized(async () => {
      if (!await this.options.isOwned(input.root)) throw new Error("SDK subagent owner unavailable");
      saveSubagentSdkAssociation(this.records, input);
      await this.persist();
    }, true);
  }
  async readSdkAssociation(input: Parameters<typeof readSubagentSdkAssociation>[1]) {
    return this.serialized(async () => {
      if (!await this.options.isOwned(input.root)) return null;
      const value = readSubagentSdkAssociation(this.records, input);
      return value ? structuredClone(value) : null;
    });
  }
  async linkSdkThread(input: Parameters<typeof linkSubagentSdkThread>[1]) {
    return this.serialized(async () => {
      if (!await this.options.isOwned(input.root)) throw new Error("SDK subagent owner unavailable");
      linkSubagentSdkThread(this.records, input);
      await this.persist();
    }, true);
  }
  private clearApprovals(root: string, taskId?: string): void {
    for (const [key, owner] of this.approvals) {
      if (owner.record.snapshot.workflow.rootSessionId !== root) continue;
      if (taskId && owner.taskId !== taskId) continue;
      this.approvals.delete(key);
    }
  }
  async registerTool(root: string, call: string, objective: string): Promise<void> {
    await this.serialized(async () => {
      z.string().uuid().parse(root); z.string().min(1).max(200).parse(call);
      if (!await this.options.isOwned(root) || this.records.some(record => record.snapshot.workflow.rootSessionId === root && record.call === call)) return;
      if (this.records.length >= 1000) throw new Error("OMP Task 历史超出保存上限。");
      const now = new Date().toISOString();
      this.records.push({ call, objective: objective.slice(0, 20_000) || "OMP Task", nativeIds: {}, agentNames: {}, outputs: {}, tools: {}, sdkAssociations: [], resultFiles: {}, snapshot: {
        version: 1, workflow: { id: randomUUID(), rootSessionId: root, strategy: "single", status: "running", planRevision: 1,
          budget: { maxTasks: 12, maxActiveChildren: 4, maxToolCalls: 24, maxDurationMs: null, taskCount: 0, toolCalls: 0, modelCalls: 0, tokens: null, cost: null },
          createdAt: now, updatedAt: now, stoppedAt: null, rootSettled: false }, tasks: [], attempts: [], results: [], events: [],
      } });
      await this.persist();
    }, true);
  }
  /** `surfacedApproval: false` means Main answered this request from its own
   *  policy (auto review, remembered or scoped consent). The user never gets a
   *  card, so the child must not report a wait it never entered. */
  async ingest(
    event: BosagentRuntimeEvent,
    options?: { surfacedApproval?: boolean },
  ): Promise<void> {
    if (event.type !== "runtime.subagent" && event.type !== "runtime.ui-request" && event.type !== "runtime.ui-cancel" && event.type !== "runtime.settled" && !(event.type === "runtime.status" && event.status === "interrupted")) return;
    if (event.type === "runtime.ui-request" && options?.surfacedApproval === false) return;
    let orphan: string | undefined;
    await this.serialized(async () => {
      const updated: OrchestrationSnapshot[] = [];
      if (!await this.options.isOwned(event.sessionId)) return;
      const owned = this.records.filter(record => record.snapshot.workflow.rootSessionId === event.sessionId);
      if (event.type === "runtime.settled" || (event.type === "runtime.status" && event.status === "interrupted")) {
        this.clearApprovals(event.sessionId);
        for (const record of owned) {
          const firstSettle = !record.snapshot.workflow.rootSettled;
          record.snapshot.workflow.rootSettled = true;
          if (event.type === "runtime.status") {
            for (const task of record.snapshot.tasks) if (!taskIsTerminal(task.status)) {
              task.status = "interrupted";
              task.updatedAt = new Date().toISOString();
              const attempt = record.snapshot.attempts.find(item => item.id === task.currentAttemptId);
              if (attempt && !taskIsTerminal(attempt.status)) { attempt.status = "interrupted"; attempt.endedAt = task.updatedAt; }
              recordSubagentEvent(record, task.id, task.currentAttemptId, "interrupted");
            }
          } else if (firstSettle) {
            for (const task of record.snapshot.tasks) {
              recordSubagentEvent(record, task.id, task.currentAttemptId, "root_settled");
            }
          }
          updateSubagentRecord(record); updated.push(structuredClone(record.snapshot));
        }
      } else if (event.type === "runtime.ui-request" || event.type === "runtime.ui-cancel") {
        const approvalKey = event.sessionId + "/" + event.requestId;
        const owner = event.type === "runtime.ui-cancel"
          ? this.approvals.get(approvalKey)
          : (() => {
              if (!event.nativeSubagentId) return undefined;
              const record = owned.find(item => Object.values(item.nativeIds).includes(event.nativeSubagentId!));
              const taskId = record ? Object.entries(record.nativeIds).find(([, value]) => value === event.nativeSubagentId)?.[0] : undefined;
              if (!record || !taskId) return undefined;
              const value = { record, taskId };
              this.approvals.set(approvalKey, value);
              return value;
            })();
        const task = owner?.record.snapshot.tasks.find(item => item.id === owner.taskId);
        if (owner && task && !taskIsTerminal(task.status)) {
          task.status = event.type === "runtime.ui-request" ? "waiting_input" : "running";
          task.waitingReason = event.type === "runtime.ui-request" ? "approval" : null;
          task.updatedAt = new Date().toISOString();
          recordSubagentEvent(owner.record, task.id, task.currentAttemptId,
            event.type === "runtime.ui-request" ? "approval_requested" : "approval_resolved",
            event.type === "runtime.ui-request" ? event.toolName ?? "" : "",
          );
          updateSubagentRecord(owner.record);
          updated.push(structuredClone(owner.record.snapshot));
        }
        if (event.type === "runtime.ui-cancel") this.approvals.delete(approvalKey);
      } else if (event.type === "runtime.subagent") {
        // The child id is the stable identity: a drifted parent call id must not
        // orphan a child that already reported progress.
        const record = owned.find(record => record.call === event.parentToolCallId)
          ?? owned.find(record => Object.values(record.nativeIds).includes(event.nativeId));
        if (!record) { if (event.status === "started") orphan = event.nativeId; return; }
        const snapshot = record.snapshot, taskId = subagentDisplayId(event.sessionId, event.nativeId);
        let task = snapshot.tasks.find(task => task.id === taskId);
        const created = !task;
        if (!task) {
          if (snapshot.tasks.length >= 20 || snapshot.attempts.length >= 80) { orphan = event.nativeId; return; }
          task = createSubagentTask(record, event, taskId);
        }
        const resumed = !created &&
          subagentResumed(task, snapshot.events, event.status);
        if (resumed && !resumeSubagentAttempt(record, task)) { orphan = event.nativeId; return; }
        if (!created && taskIsTerminal(task.status) && !resumed) {
          this.clearApprovals(event.sessionId, task.id);
          // A lifecycle frame may settle before its final progress payload.
          // Enrich the same outcome only; stale progress must not revive a
          // task, change its terminal status, or extend the recorded duration.
          if (task.status !== status(event.status)) return;
          const previousOutput = record.outputs[taskId];
          const previous = snapshot.results.find(item => item.taskId === taskId);
          const previousBody = previous?.body?.version, previousTruncated = previous?.summaryTruncated;
          if (!event.output?.trim() && previous?.body) return;
          if (event.output?.trim()) record.outputs[taskId] = event.output;
          const attempt = snapshot.attempts.find(item => item.id === task!.currentAttemptId)!;
          if (task.status === "failed" && event.output?.trim()) attempt.failure = event.output.slice(0, 4000);
          if (task.status === "succeeded" && record.outputs[taskId]?.trim()) await this.saveResult(record, taskId, attempt.id, event.outputTruncated);
          if (previousOutput === record.outputs[taskId] &&
              previousBody === previous?.body?.version && previousTruncated === previous?.summaryTruncated) return;
          updateSubagentRecord(record);
          await this.persist();
          this.options.emit?.(structuredClone(snapshot));
          return;
        }
        const previousStatus = task.status;
        const previousTool = created ? null : task.currentTool;
        task.status = status(event.status); task.waitingReason = null; task.updatedAt = new Date().toISOString();
        if (event.task) task.objective = event.task;
        if (event.output?.trim()) record.outputs[taskId] = event.output;
        if (event.currentTool !== undefined) {
          record.tools[taskId] = event.currentTool;
          task.currentTool = event.currentTool;
        }
        if (taskIsTerminal(task.status)) task.currentTool = null;
        const attempt = snapshot.attempts.find(attempt => attempt.id === task!.currentAttemptId)!;
        attempt.status = task.status;
        if (resumed) attempt.endedAt = null;
        if (taskIsTerminal(task.status)) attempt.endedAt = task.updatedAt;
        if (task.status === "failed" && record.outputs[taskId]?.trim()) attempt.failure = record.outputs[taskId].slice(0, 4000);
        if (taskIsTerminal(task.status)) this.clearApprovals(event.sessionId, task.id);
        if (record.outputs[taskId]?.trim() && task.status === "succeeded") await this.saveResult(record, taskId, attempt.id, event.outputTruncated);
        if (created || resumed || previousStatus !== task.status) {
          recordSubagentEvent(record, task.id, task.currentAttemptId,
            subagentLifecycleEventType(event.status),
            event.currentTool ?? (event.status === "failed" ? event.output ?? "" : ""),
          );
        }
        if (event.currentTool && event.currentTool !== previousTool)
          recordSubagentEvent(record, task.id, task.currentAttemptId, "tool", event.currentTool);
        updateSubagentRecord(record); updated.push(structuredClone(snapshot));
      }
      await this.persist();
      for (const snapshot of updated) this.options.emit?.(snapshot);
    }, true);
    if (orphan) await this.options.stop(event.sessionId, orphan);
  }
  private async saveResult(record: Record, taskId: string, attemptId: string, truncated?: boolean): Promise<void> {
    const { snapshot } = record;
    const existing = snapshot.results.find(result => result.taskId === taskId && result.attemptId === attemptId);
    if (existing) existing.summary = record.outputs[taskId];
    else snapshot.results.push({ taskId, attemptId, planRevision: 1, summary: record.outputs[taskId], evidenceRefs: [], artifactRefs: [], checks: [], unresolved: [], validationStatus: "valid", createdAt: snapshot.tasks.find(task => task.id === taskId)!.updatedAt });
    const result = snapshot.results.find(item => item.taskId === taskId && item.attemptId === attemptId)!;
    result.summaryTruncated = truncated ?? result.summaryTruncated ?? result.summary.endsWith("\n…");
    await captureSubagentResult(record, taskId, this.options);
  }
  /** Cold-start presentation must not run against an empty record set. */
  ready(): Promise<void> {
    return this.serialized(async () => undefined);
  }
  async list(): Promise<OrchestrationSnapshot[]> {
    return this.serialized(async () => {
      const result: OrchestrationSnapshot[] = [];
      for (const record of this.records) if (record.snapshot.tasks.length && await this.options.isOwned(record.snapshot.workflow.rootSessionId)) result.push(structuredClone(record.snapshot));
      return result;
    });
  }
  /** Immediate in-memory view for command routing while the persistence queue is busy. */
  snapshotNow(): OrchestrationSnapshot[] {
    return this.records
      .filter(record => record.snapshot.tasks.length > 0)
      .map(record => structuredClone(record.snapshot));
  }
  decorate(state: AgentState): AgentState {
    const decorated = decorateSubagentState(this.records, state);
    return projectLiveAgentActivities(this.records, decorated, state.sessionId
      ? this.activitySource?.(state.sessionId, state.runId, state.generation) ?? null : null);
  }
  private activitySource?: import("../bos-sdk/assistant-sync").SdkAssistantSync["activitySnapshot"];
  setActivitySource(source: NonNullable<OmpSubagentProjection["activitySource"]>): void { this.activitySource = source; }
  approvalTool(event: BosagentRuntimeEvent) { return subagentApprovalTool(this.records, event); }
  approvalContext(event: BosagentRuntimeEvent): { rootSessionId: string; workflowId: string; taskId: string; workerId: string | null; title: string } | null {
    return subagentApprovalContext(this.records, event);
  }
  /** Teardown is confirmed, but storage may be unavailable: display interruption. */
  interrupt(root: string): void {
    for (const record of this.records.filter(record => record.snapshot.workflow.rootSessionId === root)) {
      record.snapshot.workflow.rootSettled = true;
      const now = new Date().toISOString();
      for (const task of record.snapshot.tasks) if (!taskIsTerminal(task.status)) {
        task.status = "interrupted";
        task.updatedAt = now;
        const attempt = record.snapshot.attempts.find(item => item.id === task.currentAttemptId);
        if (attempt && !taskIsTerminal(attempt.status)) { attempt.status = "interrupted"; attempt.endedAt = now; }
        recordSubagentEvent(record, task.id, task.currentAttemptId, "interrupted");
      }
      for (const attempt of record.snapshot.attempts) if (!taskIsTerminal(attempt.status)) { attempt.status = "interrupted"; attempt.endedAt = now; }
      updateSubagentRecord(record);
      this.options.emit?.(structuredClone(record.snapshot));
    }
  }
  decorateWorkspace(workspace: WorkspaceSnapshot): WorkspaceSnapshot {
    return decorateSubagentWorkspace(this.records, workspace);
  }
  async associateLiveSdkEntries(workspace: WorkspaceSnapshot): Promise<WorkspaceSnapshot> {
    await this.ready().catch(() => undefined);
    return associateLiveSdkEntries(this.records, decorateSubagentWorkspace(this.records, workspace));
  }
  childSessionId(root: string, nativeId: string): string | undefined {
    for (const record of this.records) {
      if (record.snapshot.workflow.rootSessionId !== root) continue;
      const taskId = Object.entries(record.nativeIds).find(([, id]) => id === nativeId)?.[0];
      if (taskId) return taskId;
    }
    return undefined;
  }
  async nativeIdFor(root: string, taskId: string): Promise<string | null> {
    return this.serialized(async () => {
      z.string().uuid().parse(root); z.string().uuid().parse(taskId);
      const record = this.records.find(item => item.snapshot.workflow.rootSessionId === root);
      return record?.nativeIds[taskId] ?? null;
    });
  }
  childStates(root: string, liveState?: (sessionId: string) => AgentState): AgentState[] {
    return subagentStates(this.records, root, liveState);
  }
  async stopWorkflow(workflow: string): Promise<void> {
    const snapshots = this.snapshotNow(), record = snapshots.find(snapshot => snapshot.workflow.id === workflow);
    if (!record) throw new Error("找不到任务或任务没有归属。");
    await this.stopTasks(snapshots.filter(snapshot => snapshot.workflow.rootSessionId === record.workflow.rootSessionId));
  }
  async stopRoot(root: string): Promise<void> {
    const snapshots = this.snapshotNow();
    if (!snapshots.some(snapshot => snapshot.workflow.rootSessionId === root)) throw new Error("找不到任务或任务没有归属。");
    await this.stopTasks(snapshots.filter(snapshot => snapshot.workflow.rootSessionId === root));
  }
  private async stopTasks(snapshots: readonly OrchestrationSnapshot[]): Promise<void> {
    const results = await Promise.allSettled(
      snapshots.flatMap(snapshot => snapshot.tasks.map(task => this.stopTask(snapshot.workflow.id, task.id))),
    );
    const failure = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
    if (failure) throw failure.reason;
  }
  async stopTask(workflow: string, task: string): Promise<void> {
    const key = workflow + "/" + task;
    const pending = this.stops.get(key);
    if (pending) return pending;
    const operation = this.stopOwnedTask(workflow, task);
    this.stops.set(key, operation);
    try { await operation; } finally { if (this.stops.get(key) === operation) this.stops.delete(key); }
  }
  private async stopOwnedTask(workflow: string, task: string): Promise<void> {
    let record = this.records.find(record => record.snapshot.workflow.id === workflow);
    let node = record?.snapshot.tasks.find(node => node.id === task);
    if (!record || !node || !await this.options.isOwned(record.snapshot.workflow.rootSessionId))
      throw new Error("找不到任务或任务没有归属。");
    record = this.records.find(record => record.snapshot.workflow.id === workflow);
    node = record?.snapshot.tasks.find(node => node.id === task);
    if (!record || !node) throw new Error("找不到任务或任务没有归属。");
    if (taskIsTerminal(node.status)) return;
    const root = record.snapshot.workflow.rootSessionId;
    const nativeId = record.nativeIds[task];
    if (!nativeId) throw new Error("Worker 尚未获得原生会话标识。");
    await this.options.stop(root, nativeId);
    const now = new Date().toISOString();
    node.status = "cancelled";
    node.updatedAt = now;
    const attempt = record.snapshot.attempts.find(item => item.id === node?.currentAttemptId);
    if (attempt && !taskIsTerminal(attempt.status)) {
      attempt.status = "cancelled";
      attempt.endedAt = now;
    }
    // A user stop is the one cancellation OMP cannot legitimately resume.
    // Lifecycle aborts reuse "stopped", so this marker keeps them apart.
    recordSubagentEvent(record, task, node.currentAttemptId, USER_STOP_EVENT);
    updateSubagentRecord(record);
    this.options.emit?.(structuredClone(record.snapshot));
    void this.serialized(() => this.persist(), true).catch(() => undefined);
  }
}
