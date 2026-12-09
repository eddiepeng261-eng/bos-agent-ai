import { createHash } from "node:crypto";
import type { ScheduledManagementParams } from "../shared/scheduled-management-tool";
import type {
  ScheduledProjectOption,
  ScheduledTask,
  ScheduledTaskCommand,
} from "../shared/scheduled";
import type { ScheduledTaskService } from "./scheduled-task-service";
import { ScheduledFault, sameScheduledProject } from "./scheduled-primitives";

/** Uses the service command queue for both the authorization check and mutation. */
export async function manageScheduledTasks(options: {
  service: ScheduledTaskService;
  projectForSource: (sessionId: string) => Promise<ScheduledProjectOption>;
  sourceSessionId: string;
  toolCallId: string;
  params: ScheduledManagementParams;
  approvedProject: ScheduledProjectOption;
  signal: AbortSignal;
}) {
  const { service, params, approvedProject, signal } = options;
  const inScope = (task: ScheduledTask) =>
    task.cwd === approvedProject.cwd &&
    JSON.stringify(task.project) === JSON.stringify(approvedProject.ref);
  const checkSource = async () => {
    const current = await options.projectForSource(options.sourceSessionId);
    if (signal.aborted) throw new ScheduledFault("request_cancelled");
    if (!sameScheduledProject(current, approvedProject))
      throw new ScheduledFault("request_conflict");
  };
  await checkSource();
  const requestId =
    "scheduled-tool:" +
    createHash("sha256")
      .update(JSON.stringify([options.sourceSessionId, options.toolCallId]))
      .digest("hex");
  const command: ScheduledTaskCommand =
    params.action === "list"
      ? { action: "list" }
      : params.action === "stop"
        ? { action: "stopRun", taskId: params.taskId, runId: params.runId }
        : params.action === "delete"
          ? {
              action: "delete",
              taskId: params.taskId,
              expectedVersion: params.expectedVersion,
              requestId,
            }
          : {
              action: "setEnabled",
              taskId: params.taskId,
              expectedVersion: params.expectedVersion,
              enabled: params.action === "resume",
              requestId,
            };
  const result = await service.execute(command, async (tasks) => {
    await checkSource();
    if (params.action === "list") return;
    const task = tasks.find((item) => item.id === params.taskId);
    if (!task) throw new ScheduledFault("not_found");
    if (!inScope(task)) throw new ScheduledFault("permission_denied");
    if (task.version !== params.expectedVersion)
      throw new ScheduledFault("request_conflict");
  });
  if (result.operation?.error)
    throw new ScheduledFault(
      result.operation.error.code,
      result.operation.error.fields,
    );
  return {
    action: params.action,
    ...("taskId" in params ? { taskId: params.taskId } : {}),
    tasks: result.tasks.filter(inScope).map((task) => ({
      taskId: task.id,
      name: task.name,
      schedule: task.schedule,
      enabled: task.enabled,
      version: task.version,
      activeRunId: task.activeRunId,
      lastRunStatus: task.lastRunStatus,
      nextRunAt: task.nextRunAt,
    })),
  };
}
