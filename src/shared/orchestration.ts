import { z } from "zod";
import { readSubagentResultSchema, subagentResultBodySchema, subagentResultPageSchema } from "./subagent-results";
import { readSubagentSdkRoundSchema, subagentSdkRoundBodySchema } from "./subagent-sdk-history";
import { expertIdSchema, expertSnapshotSchema } from "./experts";
import { workerIdSchema } from "./workers";

// "auto" / "collaborative" 仅为读取旧持久化快照保留。
// 产品入口已去掉协作策略开关：Agent 默认可派 Task，Ask/Plan 不派。
export const executionStrategySchema = z.enum([
  "auto",
  "single",
  "collaborative",
]);
export const workflowStatusSchema = z.enum([
  "running",
  "waiting_input",
  "stopping",
  "completed",
  "partial",
  "failed",
  "cancelled",
  "interrupted",
]);
export const taskStatusSchema = z.enum([
  "queued",
  "running",
  "waiting_dependency",
  "waiting_input",
  "validating",
  "succeeded",
  "failed",
  "cancelled",
  "interrupted",
  "stale",
]);

const id = z.string().uuid();
const timestamp = z.string().datetime();

export const workflowBudgetSchema = z.object({
    maxTasks: z.number().int().positive().max(20),
    maxActiveChildren: z.number().int().positive().max(10),
  maxToolCalls: z.number().int().positive().max(200),
  maxDurationMs: z.number().int().positive().max(86_400_000).nullable(),
  taskCount: z.number().int().nonnegative(),
  toolCalls: z.number().int().nonnegative(),
  modelCalls: z.number().int().nonnegative(),
  tokens: z.number().int().nonnegative().nullable(),
  cost: z.number().nonnegative().nullable(),
});

export const taskPolicySchema = z.object({
  readOnly: z.boolean(),
  allowMcp: z.boolean(),
  permissionVersion: z.number().int().nonnegative(),
});

export const workflowRunSchema = z.object({
  id,
  rootSessionId: id,
  strategy: executionStrategySchema,
  status: workflowStatusSchema,
  planRevision: z.number().int().positive(),
  budget: workflowBudgetSchema,
  createdAt: timestamp,
  updatedAt: timestamp,
  stoppedAt: timestamp.nullable(),
  rootSettled: z.boolean(),
});

export const taskNodeSchema = z.object({
  id,
  workflowId: id,
  title: z.string().min(1).max(180),
  titleIsFallback: z.literal(true).optional(),
  workerId: workerIdSchema.nullable().default(null),
  objective: z.string().min(1).max(20_000),
  scope: z.string().max(20_000),
  acceptance: z.array(z.string().min(1).max(2_000)).max(12),
  inputRefs: z.array(z.string().uuid()).max(24),
  dependsOn: z.array(id).max(12),
  required: z.boolean(),
  policy: taskPolicySchema,
  status: taskStatusSchema,
  waitingReason: z.string().max(500).nullable(),
  currentTool: z.string().max(200).nullable().default(null),
  sessionId: id.nullable(),
  currentAttemptId: id.nullable(),
  idempotencyKey: z.string().min(1).max(200).nullable(),
  planRevision: z.number().int().positive(),
  expertSnapshot: expertSnapshotSchema.nullable().default(null),
  collaborationRoleId: expertIdSchema.nullable().default(null),
  createdAt: timestamp,
  updatedAt: timestamp,
});

export const attemptSchema = z.object({
  id,
  taskId: id,
  sessionId: id,
  runnerRunId: id.nullable(),
  runtimeGeneration: z.number().int().nonnegative(),
  status: taskStatusSchema,
  startedAt: timestamp.nullable(),
  endedAt: timestamp.nullable(),
  failure: z.string().max(4_000).nullable(),
  usage: z.object({
    tokens: z.number().int().nonnegative().nullable(),
    cost: z.number().nonnegative().nullable(),
  }),
});

export const artifactRefSchema = z.object({
  id,
  workflowId: id,
  taskId: id,
  displayName: z.string().min(1).max(240),
  mediaType: z.string().min(1).max(160),
  size: z.number().int().nonnegative(),
  hash: z.string().min(1).max(256),
  version: z.number().int().positive(),
  privateStorageKey: z.string().min(1).max(4096),
});

export const taskResultSchema = z.object({
  taskId: id,
  attemptId: id,
  planRevision: z.number().int().positive(),
  summary: z.string().min(1).max(50_000),
  summaryTruncated: z.boolean().optional(),
  body: subagentResultBodySchema.optional(),
  evidenceRefs: z.array(z.string().uuid()).max(24),
  artifactRefs: z.array(artifactRefSchema).max(24),
  checks: z.array(z.string().min(1).max(2_000)).max(24),
  unresolved: z.array(z.string().min(1).max(2_000)).max(24),
  validationStatus: z.enum(["valid", "invalid", "pending"]),
  createdAt: timestamp,
});

export const orchestrationEventSchema = z.object({
  sequence: z.number().int().positive(),
  at: timestamp,
  type: z.string().min(1).max(120),
  taskId: id.nullable(),
  attemptId: id.nullable(),
  planRevision: z.number().int().positive(),
  detail: z.string().max(4_000),
});

export const orchestrationSnapshotSchema = z.object({
  version: z.literal(1),
  workflow: workflowRunSchema,
  tasks: z.array(taskNodeSchema).max(20),
  attempts: z.array(attemptSchema).max(80),
  results: z.array(taskResultSchema).max(80),
  events: z.array(orchestrationEventSchema).max(300),
});

export const delegationInputSchema = z.object({
  agent: workerIdSchema,
  task: z.string().trim().min(1).max(20_000),
  description: z.string().trim().min(1).max(180).optional(),
});

export const orchestrationCommandSchema = z.discriminatedUnion("action", [
  readSubagentResultSchema,
  readSubagentSdkRoundSchema,
  z.object({ action: z.literal("list") }).strict(),
  z.object({ action: z.literal("stopRoot"), rootSessionId: id }).strict(),
  z.object({ action: z.literal("stopWorkflow"), workflowId: id }).strict(),
  z.object({ action: z.literal("stopTask"), workflowId: id, taskId: id }).strict(),
  z.object({ action: z.literal("retryTask"), workflowId: id, taskId: id }).strict(),
  z
    .object({
      action: z.literal("adjust"),
      workflowId: id,
      text: z.string().trim().min(1).max(20_000),
    })
    .strict(),
  z.object({ action: z.literal("resume"), workflowId: id }).strict(),
]);

export const orchestrationResultSchema = z.object({
  snapshots: z.array(orchestrationSnapshotSchema),
  resultBody: subagentResultPageSchema.optional(),
  sdkRoundBody: subagentSdkRoundBodySchema.optional(),
});

export type ExecutionStrategy = z.infer<typeof executionStrategySchema>;
export type WorkflowStatus = z.infer<typeof workflowStatusSchema>;
export type TaskStatus = z.infer<typeof taskStatusSchema>;
export type WorkflowRun = z.infer<typeof workflowRunSchema>;
export type WorkflowBudget = z.infer<typeof workflowBudgetSchema>;
export type TaskNode = z.infer<typeof taskNodeSchema>;
export type Attempt = z.infer<typeof attemptSchema>;
export type TaskResult = z.infer<typeof taskResultSchema>;
export type OrchestrationEvent = z.infer<typeof orchestrationEventSchema>;
export type OrchestrationSnapshot = z.infer<typeof orchestrationSnapshotSchema>;
export type DelegationInput = z.infer<typeof delegationInputSchema>;
export type OrchestrationCommand = z.infer<typeof orchestrationCommandSchema>;
export type OrchestrationResult = z.infer<typeof orchestrationResultSchema>;

export type RootAgentActivityTask = {
  snapshot: OrchestrationSnapshot;
  task: TaskNode;
  attempt: Attempt | null;
  result: TaskResult | null;
};

export type RootAgentActivity = {
  rootSessionId: string;
  workflows: OrchestrationSnapshot[];
  tasks: RootAgentActivityTask[];
  childSessionIds: string[];
  counts: {
    total: number;
    live: number;
    queued: number;
    running: number;
    waitingInput: number;
    succeeded: number;
    failed: number;
    stopped: number;
  };
  hasPendingApproval: boolean;
  hasLiveTasks: boolean;
};

export function taskIsTerminal(status: TaskStatus): boolean {
  return ["succeeded", "failed", "cancelled", "interrupted", "stale"].includes(
    status,
  );
}

/**
 * Build the current root-session view from every workflow owned by that root.
 * This is intentionally pure so Main and Renderer use the same scope and
 * ordering rules without sharing runtime state.
 */
export function groupOrchestrationByRoot(
  snapshots: readonly OrchestrationSnapshot[],
  rootSessionId: string,
): RootAgentActivity {
  const workflows = snapshots
    .filter((snapshot) => snapshot.workflow.rootSessionId === rootSessionId)
    .slice()
    .sort((left, right) =>
      left.workflow.createdAt.localeCompare(right.workflow.createdAt) ||
      left.workflow.updatedAt.localeCompare(right.workflow.updatedAt) ||
      left.workflow.id.localeCompare(right.workflow.id),
    );
  const tasks = workflows
    .flatMap((snapshot) =>
      snapshot.tasks.map((task) => ({
        snapshot,
        task,
        attempt:
          task.currentAttemptId === null
            ? null
            : (snapshot.attempts.find(
                (attempt) => attempt.id === task.currentAttemptId,
              ) ?? null),
        result: resultForTask(snapshot, task.id) ?? null,
      })),
    )
    .sort(
      (left, right) =>
        left.task.createdAt.localeCompare(right.task.createdAt) ||
        left.snapshot.workflow.createdAt.localeCompare(
          right.snapshot.workflow.createdAt,
        ) ||
        left.task.id.localeCompare(right.task.id),
    );
  const counts = {
    total: tasks.length,
    live: tasks.filter(({ task }) => !taskIsTerminal(task.status)).length,
    queued: tasks.filter(({ task }) => task.status === "queued").length,
    running: tasks.filter(({ task }) => task.status === "running").length,
    waitingInput: tasks.filter(({ task }) => task.status === "waiting_input")
      .length,
    succeeded: tasks.filter(({ task }) => task.status === "succeeded").length,
    failed: tasks.filter(({ task }) => task.status === "failed").length,
    stopped: tasks.filter(({ task }) =>
      ["cancelled", "interrupted", "stale"].includes(task.status),
    ).length,
  };
  return {
    rootSessionId,
    workflows,
    tasks,
    childSessionIds: tasks.flatMap(({ task }) =>
      task.sessionId ? [task.sessionId] : [],
    ),
    counts,
    hasPendingApproval: tasks.some(
      ({ task }) =>
        task.status === "waiting_input" && task.waitingReason === "approval",
    ),
    hasLiveTasks: counts.live > 0,
  };
}

export function rootChildSessionIds(
  snapshots: readonly OrchestrationSnapshot[],
  rootSessionId: string,
): string[] {
  return groupOrchestrationByRoot(snapshots, rootSessionId).childSessionIds;
}

/** Look up a Task card across every workflow for this parent, not only the latest. */
export function taskByToolCallId(
  snapshots: readonly OrchestrationSnapshot[],
  toolCallId: string,
): { snapshot: OrchestrationSnapshot; task: TaskNode } | undefined {
  if (!toolCallId) return undefined;
  for (const snapshot of snapshots) {
    const task = snapshot.tasks.find(
      (item) => item.idempotencyKey === toolCallId,
    );
    if (task) return { snapshot, task };
  }
  return undefined;
}

export function resultForTask(
  snapshot: OrchestrationSnapshot,
  taskId: string,
): TaskResult | undefined {
  const task = snapshot.tasks.find((item) => item.id === taskId);
  if (!task?.currentAttemptId) return undefined;
  return snapshot.results.find(
    (result) =>
      result.taskId === taskId &&
      result.attemptId === task.currentAttemptId &&
      result.planRevision === task.planRevision &&
      result.validationStatus === "valid",
  );
}

export function taskDependenciesSatisfied(
  snapshot: OrchestrationSnapshot,
  task: TaskNode,
): boolean {
  return task.dependsOn.every((dependencyId) =>
    Boolean(resultForTask(snapshot, dependencyId)),
  );
}

/** A task may depend only on existing nodes and never on itself or a descendant. */
export function wouldCreateDependencyCycle(
  tasks: readonly Pick<TaskNode, "id" | "dependsOn">[],
  taskId: string,
  dependencyId: string,
): boolean {
  if (taskId === dependencyId) return true;
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const visited = new Set<string>();
  const visit = (id: string): boolean => {
    if (id === taskId) return true;
    if (visited.has(id)) return false;
    visited.add(id);
    return (byId.get(id)?.dependsOn ?? []).some(visit);
  };
  return visit(dependencyId);
}
