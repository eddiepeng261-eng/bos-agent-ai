import type {
  ScheduleRule,
  ScheduledDraftSeed,
  ScheduledTaskView,
  ScheduledRun,
  ScheduledTaskDraft,
  ScheduledProjectRef,
  ScheduledPreview,
  ScheduledError,
} from "../../shared/scheduled";
import { validateScheduledDraft } from "../../shared/scheduled";
import { previewSchedule } from "../../shared/schedule-rules";
/** Local preview, or the schedule error instead of a time that cannot run. */
export function editorPreview(
  rule: ScheduleRule,
  error: ScheduledError | null,
  nowMs: number,
): ScheduledPreview {
  return error ? { nextRunAt: null, error } : previewSchedule(rule, nowMs);
}
/**
 * Errors the form should show right now. Time fields report as soon as they are
 * edited, text fields only after they were left or the user tried to save, so a
 * new task never opens covered in red. Server errors always win.
 */
export function visibleDraftErrors(
  draft: ScheduledTaskDraft,
  state: {
    touched: ReadonlySet<string>;
    attempted: boolean;
    committed: ScheduledError["fields"];
    nowMs: number;
  },
): ScheduledError["fields"] {
  const live = validateScheduledDraft(draft, state.nowMs)?.fields ?? {};
  const shown: ScheduledError["fields"] = {};
  for (const key of [
    "schedule",
    "endsAt",
    "name",
    "prompt",
    "project",
    "stopCondition",
  ] as const)
    if (
      live[key] &&
      (key === "schedule" ||
        key === "endsAt" ||
        state.attempted ||
        state.touched.has(key))
    )
      shown[key] = live[key];
  const committed: ScheduledError["fields"] = { ...state.committed };
  // A follow-up task has no mode field to point at, and its source cannot move,
  // so a rejected context edit is reported on the project field.
  if (committed.mode === "follow_up_locked") {
    committed.project = "follow_up_locked";
    delete committed.mode;
  }
  return { ...shown, ...committed };
}
export type ScheduledEditorState = {
  name: string;
  prompt: string;
  project: ScheduledProjectRef | null;
  enabled: boolean;
  notificationPolicy: ScheduledTaskDraft["notificationPolicy"];
  endsAt: string | null;
  stopCondition: string;
  kind: ScheduleRule["type"];
  rules: Record<ScheduleRule["type"], ScheduleRule>;
};
/** Digits only, no leading zeros: "0005" reads as "5", "0" stays "0". */
/**
 * What the plan is doing, which a single `enabled` flag cannot say: a one-off
 * that ran is finished, one that missed its window is expired, a plan past its
 * end date is finished too, and everything else that is off is paused
 * (PRD 9, optimization spec 8.5).
 */
export function taskStateKey(
  task: Pick<
    ScheduledTaskView,
    "enabled" | "schedule" | "lastRunAt" | "lastRunStatus" | "endsAt"
  > & { endedReason?: ScheduledTaskView["endedReason"] },
  nowMs = Date.now(),
): string {
  if (task.enabled) return "scheduled.states.active";
  // A stop condition is an explicit completion signal, unlike a plain pause.
  if (task.endedReason === "stop_condition")
    return "scheduled.states.completed";
  if (task.schedule.type === "once") {
    if (task.lastRunStatus === "skipped") return "scheduled.states.expired";
    if (task.lastRunAt) return "scheduled.states.completed";
    return task.endsAt && Date.parse(task.endsAt) <= nowMs
      ? "scheduled.states.expired"
      : "scheduled.states.paused";
  }
  return task.endsAt && Date.parse(task.endsAt) <= nowMs
    ? "scheduled.states.completed"
    : "scheduled.states.paused";
}
export function normalizeIntervalText(text: string): string {
  return text.replace(/^0+(?=\d)/, "");
}
/**
 * The form draft of a task. Context mode and source conversation are not part of
 * it: a task created here is always independent, and a follow-up task keeps the
 * source it was created in, so neither is editable (PRD 5.3).
 */
export function draftFromTask(task: ScheduledTaskView): ScheduledTaskDraft {
  return {
    name: task.name,
    prompt: task.prompt,
    project: task.project,
    enabled: task.enabled,
    notificationPolicy: task.notificationPolicy,
    endsAt: task.endsAt ?? null,
    stopCondition: task.stopCondition ?? null,
    schedule: task.schedule,
  };
}
export function createScheduledEditorState(
  task: ScheduledTaskView | null,
  timeZone: string,
  nowMs: number,
  draft?: ScheduledDraftSeed["draft"] | null,
): ScheduledEditorState {
  const rules: ScheduledEditorState["rules"] = {
    daily: { type: "daily", localTime: "09:00", timeZone },
    weekly: { type: "weekly", weekdays: [1], localTime: "09:00", timeZone },
    monthly: { type: "monthly", dayOfMonth: 1, localTime: "09:00", timeZone },
    once: { type: "once", at: new Date(nowMs + 3_600_000).toISOString() },
    interval: { type: "interval", everyMinutes: 60 },
  };
  const schedule = task?.schedule ?? draft?.schedule;
  if (schedule) rules[schedule.type] = schedule;
  return {
    name: task?.name ?? draft?.name ?? "",
    prompt: task?.prompt ?? draft?.prompt ?? "",
    project: task?.project ?? null,
    enabled: task?.enabled ?? draft?.enabled ?? true,
    notificationPolicy:
      task?.notificationPolicy ?? draft?.notificationPolicy ?? "all",
    endsAt: task?.endsAt ?? draft?.endsAt ?? null,
    stopCondition: task?.stopCondition ?? draft?.stopCondition ?? "",
    kind: schedule?.type ?? "daily",
    rules,
  };
}
export function switchScheduledPeriod(
  state: ScheduledEditorState,
  kind: ScheduleRule["type"],
): ScheduledEditorState {
  return { ...state, kind };
}
export function editorDraft(state: ScheduledEditorState) {
  // Keep persisted and user-entered names; only unnamed new drafts follow the
  // first instruction line. The schema counts UTF-16 units, so avoid cutting
  // an emoji in half at its 120-unit boundary.
  const suggestedName = (
    state.prompt.split(/\r\n?|\n/u).find((line) => line.trim()) ?? ""
  )
    .trim()
    .slice(0, 120)
    .replace(/[\uD800-\uDBFF]$/u, "")
    .trim();
  return {
    name: state.name.trim() || suggestedName,
    prompt: state.prompt,
    project: state.project,
    enabled: state.enabled,
    notificationPolicy: state.notificationPolicy,
    endsAt: state.endsAt,
    stopCondition: state.stopCondition.trim() || null,
    schedule: state.rules[state.kind],
  };
}
export function isScheduledDraftDirty(initial: unknown, current: unknown) {
  return JSON.stringify(initial) !== JSON.stringify(current);
}
export function createScheduledPreviewController() {
  let sequence = 0;
  return {
    invalidate() {
      sequence++;
    },
    async request(
      draft: ScheduledTaskDraft,
      fetch: (draft: ScheduledTaskDraft) => Promise<ScheduledPreview>,
      success: (preview: ScheduledPreview) => void,
      failure: (error: unknown) => void,
    ) {
      const current = ++sequence;
      try {
        const value = await fetch(draft);
        if (current === sequence) success(value);
      } catch (error) {
        if (current === sequence) failure(error);
      }
    },
  };
}
export function scheduledActionAvailability(
  task: ScheduledTaskView,
  selectedRun?: ScheduledRun | null,
) {
  const running = task.activeRunId !== null;
  return {
    run: !running && !task.projectUnavailable,
    enable: !task.projectUnavailable,
    edit: !running,
    delete: !running,
    stop:
      !!selectedRun &&
      runInFlight(selectedRun.status) &&
      selectedRun.id === task.activeRunId &&
      !task.stopping &&
      selectedRun.status !== "stopping",
    retry:
      !running && !task.projectUnavailable && selectedRun?.status === "failed",
  };
}
export function scheduledRuleLabel(
  rule: ScheduleRule,
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  if (rule.type === "once") return new Date(rule.at).toLocaleString();
  if (rule.type === "interval")
    return t("scheduled.everyMinutes", { count: rule.everyMinutes });
  if (rule.type === "daily")
    return t("scheduled.dailyAt", { time: rule.localTime });
  if (rule.type === "monthly")
    return t("scheduled.monthlyAt", {
      day: rule.dayOfMonth,
      time: rule.localTime,
    });
  return t("scheduled.weeklyAt", {
    days: rule.weekdays.map((day) => t(`scheduled.weekdays.${day}`)).join(", "),
    time: rule.localTime,
  });
}

export type ScheduledListStatus =
  | "all"
  | "enabled"
  | "paused"
  | "ended"
  | "attention";
export type ScheduledListFilter = {
  query: string;
  project: string;
  status: ScheduledListStatus;
};
export type ScheduledTaskCounts = {
  all: number;
  enabled: number;
  paused: number;
  ended: number;
  attention: number;
};
function scheduledTaskIndex(tasks: ScheduledTaskView[], runs: ScheduledRun[]) {
  const newest = [...runs].sort(
    (a, b) =>
      (b.startedAt ?? b.endedAt ?? b.scheduledFor).localeCompare(
        a.startedAt ?? a.endedAt ?? a.scheduledFor,
      ) || b.id.localeCompare(a.id),
  );
  const latest = new Map<string, ScheduledRun>();
  for (const run of newest)
    if (!latest.has(run.taskId)) latest.set(run.taskId, run);
  const state = new Map(
      tasks.map((task) => [task.id, taskStateKey(task)] as const),
    ),
    // "Needs attention" gathers everything the user has to act on: a blocked
    // project, a plan that paused itself, a run waiting for the user, an
    // unknown result, or a last run that failed (PRD 11.3).
    attention = (task: ScheduledTaskView) => {
      const status = latest.get(task.id)?.status;
      return (
        task.projectUnavailable ||
        Boolean(task.pausedReason) ||
        status === "waiting" ||
        status === "unknown" ||
        status === "failed"
      );
    },
    ended = (task: ScheduledTaskView) => {
      const value = state.get(task.id);
      return (
        value === "scheduled.states.completed" ||
        value === "scheduled.states.expired"
      );
    },
    counts: ScheduledTaskCounts = {
      all: tasks.length,
      enabled: tasks.filter((task) => task.enabled).length,
      paused: tasks.filter(
        (task) => state.get(task.id) === "scheduled.states.paused",
      ).length,
      ended: tasks.filter(ended).length,
      attention: tasks.filter(attention).length,
    };
  return { state, ended, attention, counts };
}
/** Sidebar and list counts must agree with the "needs attention" view. */
export function scheduledTaskCounts(
  tasks: ScheduledTaskView[],
  runs: ScheduledRun[],
): ScheduledTaskCounts {
  return scheduledTaskIndex(tasks, runs).counts;
}
export function selectScheduledTasks(
  tasks: ScheduledTaskView[],
  runs: ScheduledRun[],
  filter: ScheduledListFilter,
  noProjectLabel = "",
) {
  const { state, ended, attention, counts } = scheduledTaskIndex(tasks, runs);
  const query = filter.query.trim().toLocaleLowerCase();
  const items = tasks.filter(
    (task) =>
      (!query ||
        [
          task.name,
          task.prompt,
          task.project ? task.projectName : noProjectLabel,
        ].some((value) => value.toLocaleLowerCase().includes(query))) &&
      (filter.project === "all" ||
        JSON.stringify(task.project) === filter.project) &&
      (filter.status === "all" ||
        (filter.status === "enabled" && task.enabled) ||
        (filter.status === "paused" &&
          state.get(task.id) === "scheduled.states.paused") ||
        (filter.status === "ended" && ended(task)) ||
        (filter.status === "attention" && attention(task))),
  );
  return { items, counts, matchedCount: items.length };
}
export function selectTaskRuns(runs: ScheduledRun[], taskId: string) {
  return runs
    .filter((run) => run.taskId === taskId)
    .sort(
      (a, b) =>
        (b.startedAt ?? b.endedAt ?? b.scheduledFor).localeCompare(
          a.startedAt ?? a.endedAt ?? a.scheduledFor,
        ) || b.id.localeCompare(a.id),
    );
}
export function chooseSelectedRun(
  previousRunId: string | null,
  previousLatestId: string | null,
  runs: ScheduledRun[],
  fixedRunId?: string,
): string | null {
  if (fixedRunId) return previousRunId ?? fixedRunId;
  const latest = runs[0]?.id ?? null;
  if (latest !== previousLatestId) return latest;
  return runs.some((run) => run.id === previousRunId) ? previousRunId : latest;
}
/** Runs that still hold the slot; PRD 9 keeps them apart from outcomes. */
export function runInFlight(status: ScheduledRun["status"]): boolean {
  return (
    status === "queued" ||
    status === "running" ||
    status === "waiting" ||
    status === "stopping"
  );
}
/** Failures, in-flight work and "no answer yet" never read as success. */
export function runTone(
  status: ScheduledRun["status"],
): "danger" | "info" | "muted" | "success" {
  if (status === "failed") return "danger";
  if (status === "succeeded") return "success";
  return runInFlight(status) ? "info" : "muted";
}
export function runToneClass(status: ScheduledRun["status"]): string {
  const tone = runTone(status);
  return tone === "danger"
    ? "text-ui-danger"
    : tone === "info"
      ? "text-status-info"
      : tone === "success"
        ? "text-status-success"
        : "text-ui-caption";
}
export async function copyScheduledResult(
  text: string,
  writeText: (text: string) => Promise<void>,
): Promise<void> {
  await writeText(text);
}
