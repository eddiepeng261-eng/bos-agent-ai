import { randomUUID } from "node:crypto";
import { scheduledRunSchema, scheduledTaskSchema } from "../../shared/scheduled";
import { createOmpDataPaths } from "../omp/data-paths";
import { OmpDesktopProjection } from "../omp/desktop-projection";
import { ScheduledTaskStore } from "../scheduled-task-store";

export async function prepareNotificationSmokeFixture(root: string) {
  const paths = await createOmpDataPaths(root),
    desktop = new OmpDesktopProjection(paths);
  await desktop.workspace({
    action: "setOnboarding",
    onboarding: { completed: true, step: "done" },
  });
  await desktop.workspace({ action: "setLocale", locale: "zh-CN" });
  const sessionId = (await desktop.workspace({ action: "create", cwd: null }))
    .current!.summary.id;
  const archivedId = (await desktop.workspace({ action: "create", cwd: null }))
    .current!.summary.id;
  await desktop.workspace({ action: "archive", sessionId: archivedId });
  const otherSessionId = (
    await desktop.workspace({ action: "create", cwd: null })
  ).current!.summary.id;
  const now = new Date().toISOString(),
    taskId = randomUUID();
  const task = scheduledTaskSchema.parse({
    id: taskId,
    name: "Notification fixture",
    prompt: "Fixture",
    sourceSessionId: sessionId,
    cwd: await desktop.cwdForSession(sessionId),
    project: { kind: "directory", cwd: await desktop.cwdForSession(sessionId) },
    projectRepairRequired: false,
    createdByTool: null,
    schedule: { type: "interval", everyMinutes: 60 },
    enabled: false,
    notificationPolicy: "all",
    createdAt: now,
    updatedAt: now,
    nextRunAt: null,
    lastRunAt: null,
    lastRunStatus: null,
  });
  const runs = [0, 1].map((i) =>
    scheduledRunSchema.parse({
      id: randomUUID(),
      taskId,
      scheduledFor: new Date(Date.parse(now) - 10000 + i * 1000).toISOString(),
      sessionId,
      status: "succeeded",
      startedAt: new Date(Date.parse(now) - 10000 + i * 1000).toISOString(),
      endedAt: new Date(Date.parse(now) - 9500 + i * 1000).toISOString(),
      error: null,
      output: i ? "NEW_RESULT" : "OLD_RESULT",
      trigger: "manual",
      retryOfRunId: null,
      outputTruncated: false,
    }),
  );
  await new ScheduledTaskStore(paths.hostRoot).saveV2(
    { version: 2, tasks: [task], runs, deletions: [], toolCommits: [], commands: [] },
    { type: "fixture" },
  );
  return { sessionId, archivedId, otherSessionId, task, runs };
}
