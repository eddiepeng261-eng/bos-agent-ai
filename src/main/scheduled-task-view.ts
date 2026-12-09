import {
  scheduledTaskResultSchema,
  type ScheduledSnapshot,
  type ScheduledProjectOption,
  type ScheduledTaskResult,
} from "../shared/scheduled";

/** Read-only UI projection; scheduling and persistence remain in the service. */
export function scheduledTaskView(
  snapshot: ScheduledSnapshot,
  projects: ScheduledProjectOption[],
  activeTasks: ReadonlyMap<string, { runId: string; stopping: boolean }>,
  operation?: ScheduledTaskResult["operation"],
): ScheduledTaskResult {
  return scheduledTaskResultSchema.parse({
    tasks: snapshot.tasks.map((task) => ({
      ...task,
      projectName: task.project
        ? (projects.find(
            (option) =>
              JSON.stringify(option.ref) === JSON.stringify(task.project),
          )?.name ??
          task.cwd.split(/[\\/]/).pop() ??
          task.cwd)
        : "",
      projectUnavailable: task.projectRepairRequired,
      activeRunId: activeTasks.get(task.id)?.runId ?? null,
      stopping: activeTasks.get(task.id)?.stopping ?? false,
    })),
    runs: [...snapshot.runs].reverse(),
    projects: projects,
    undoableDeletes: snapshot.deletions
      .filter(
        (deletion) =>
          !deletion.restored && Date.parse(deletion.expiresAt) > Date.now(),
      )
      .map((deletion) => ({
        id: deletion.id,
        taskName: deletion.task.name,
        expiresAt: deletion.expiresAt,
      })),
    ...(operation ? { operation } : {}),
  });
}
