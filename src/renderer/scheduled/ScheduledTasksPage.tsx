import { useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import type { NotificationActivation } from "../../shared/notifications";
import { draftKey } from "../../shared/workspace";
import { selectScheduledUnread } from "../notifications/view";
import { useTranslation } from "react-i18next";
import { PanelLeftOpen } from "lucide-react";
import { toast } from "@heroui/react";
import { ScheduledCreateMenu } from "./ScheduledCreateMenu";
import { ScheduledTaskRow } from "./ScheduledTaskRow";
import type {
  ScheduledDraftSeed,
  ScheduledTaskView,
} from "../../shared/scheduled";
import type { DesktopController } from "../useDesktop";
import { btnPrimary, btnIcon } from "../ui";
import { ScheduledTaskEditorDialog } from "./ScheduledTaskEditorDialog";
import { useScheduledCommandSender } from "./use-scheduled-command-sender";
import { useScheduledEntry } from "./use-scheduled-entry";
import {
  previewScheduledTask,
  repairDraftFromTask,
  saveScheduledTask,
} from "./scheduled-editor-commands";
import { ScheduledConfirmDialog } from "./ScheduledConfirmDialog";
import { ScheduledStatusFilter } from "./ScheduledStatusFilter";
import { ScheduledProjectFilter } from "./ScheduledProjectFilter";
import { ScheduledTaskDetailsDialog } from "./ScheduledTaskDetailsDialog";
import {
  selectScheduledTasks,
  selectTaskRuns,
  runInFlight,
  type ScheduledListFilter,
} from "./scheduled-view";

export function ScheduledTasksPage({
  desktop,
  onOpenWorkspace,
  sidebarOpen,
  onOpenSidebar,
  notificationActivation,
  onActivationHandled,
  onVisibleRun,
  onLeaveGuard,
  initialDraft,
  onInitialDraftConsumed,
  initialTaskId,
  onInitialTaskConsumed,
}: {
  desktop: DesktopController;
  onOpenWorkspace: () => void;
  sidebarOpen: boolean;
  onOpenSidebar: () => void;
  notificationActivation?: NotificationActivation | null;
  onActivationHandled?: (id: string, available: boolean) => void;
  onVisibleRun?: (run: { taskId: string; runId: string } | null) => void;
  onLeaveGuard?: (guard: (() => Promise<boolean>) | null) => void;
  initialDraft?: ScheduledDraftSeed | null;
  onInitialDraftConsumed?: () => void;
  initialTaskId?: string | null;
  onInitialTaskConsumed?: () => void;
}) {
  const { t } = useTranslation(),
    [editor, setEditor] = useState<ScheduledTaskView | null | undefined>(),
    [editorDraftSeed, setEditorDraftSeed] = useState<ScheduledDraftSeed | null>(
      null,
    ),
    [details, setDetails] = useState<{
      id: string;
      tab: "details" | "runs";
      runId?: string;
    } | null>(null),
    [deleting, setDeleting] = useState<ScheduledTaskView | null>(null),
    [filter, setFilter] = useState<ScheduledListFilter>({
      query: "",
      project: "all",
      status: "all",
    }),
    [clock, setClock] = useState(Date.now());
  const { tasks, runs, projects, undoableDeletes } = desktop.scheduledTasks;
  const notificationUnread = useStore(
    desktop.notificationStore,
    (state) => state.unread,
  );
  const unread = selectScheduledUnread({ unread: notificationUnread });
  const [leaveRequestId, setLeaveRequestId] = useState<string>();
  const leaveResolver = useRef<((allow: boolean) => void) | null>(null);
  const externalLeaveId = useRef<string | undefined>(undefined);
  const handledActivation = useRef<string | undefined>(undefined);
  const leaveGuardCallback = useRef(onLeaveGuard);
  leaveGuardCallback.current = onLeaveGuard;
  useScheduledEntry({
    initialDraft,
    onInitialDraftConsumed,
    initialTaskId,
    onInitialTaskConsumed,
    tasks: desktop.scheduledTasks.tasks,
    openDraft: (seed) => {
      setEditorDraftSeed(seed);
      setEditor(null);
    },
    openTask: (id) => {
      setEditor(undefined);
      setEditorDraftSeed(null);
      setDetails({ id, tab: "details" });
    },
    openEditor: (task) => {
      setDetails(null);
      setEditorDraftSeed(null);
      setEditor(task);
    },
  });
  useEffect(() => {
    if (editor === undefined) {
      leaveResolver.current?.(true);
      leaveResolver.current = null;
      leaveGuardCallback.current?.(null);
      return;
    }
    leaveGuardCallback.current?.(
      () =>
        new Promise((resolve) => {
          leaveResolver.current?.(false);
          const id = crypto.randomUUID();
          externalLeaveId.current = id;
          leaveResolver.current = resolve;
          setLeaveRequestId(id);
        }),
    );
    return () => {
      leaveGuardCallback.current?.(null);
    };
  }, [editor]);
  useEffect(() => {
    if (
      !notificationActivation ||
      handledActivation.current === notificationActivation.id ||
      notificationActivation.destination.kind !== "scheduledRun"
    )
      return;
    const target = notificationActivation.destination;
    if (
      !tasks.some((task) => task.id === target.taskId) ||
      !runs.some(
        (run) => run.id === target.runId && run.taskId === target.taskId,
      )
    ) {
      setDetails(null);
      setError(t("notifications.unavailableTarget"));
      handledActivation.current = notificationActivation.id;
      onActivationHandled?.(notificationActivation.id, false);
      return;
    }
    setDetails({ id: target.taskId, tab: "runs", runId: target.runId });
  }, [notificationActivation?.id, tasks, runs]);
  function visibleRun(run: { taskId: string; runId: string } | null) {
    onVisibleRun?.(run);
    const target = notificationActivation?.destination;
    if (
      run &&
      target?.kind === "scheduledRun" &&
      target.taskId === run.taskId &&
      target.runId === run.runId &&
      handledActivation.current !== notificationActivation!.id
    ) {
      handledActivation.current = notificationActivation!.id;
      onActivationHandled?.(notificationActivation!.id, true);
    }
  }
  const desktopRef = useRef(desktop);
  desktopRef.current = desktop;
  useEffect(() => {
    const refresh = () => {
      void desktopRef.current
        .scheduledTaskAction({ action: "list" })
        .catch(() => {});
    };
    refresh();
    const timer = setInterval(refresh, 5000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!undoableDeletes.length) return;
    const timer = setInterval(() => setClock(Date.now()), 500);
    return () => clearInterval(timer);
  }, [undoableDeletes.length]);
  useEffect(() => {
    if (details && !tasks.some((task) => task.id === details.id))
      setDetails(null);
  }, [tasks, details]);
  const selected = selectScheduledTasks(
      tasks,
      runs,
      filter,
      t("scheduled.noProject"),
    ),
    detailTask = tasks.find((task) => task.id === details?.id);
  const projectFilters = new Map(
    projects.map((project) => [JSON.stringify(project.ref), project.name]),
  );
  for (const task of tasks)
    projectFilters.set(
      JSON.stringify(task.project),
      task.project ? task.projectName : t("scheduled.noProject"),
    );
  const { error, setError, feedback, pending, execute, act } =
    useScheduledCommandSender(desktop, (latest) =>
      setEditor((current) => (current?.id === latest.id ? latest : current)),
    );
  function edit(task: ScheduledTaskView) {
    setDetails(null);
    setEditorDraftSeed(null);
    setEditor(task);
  }
  function createManually() {
    setEditorDraftSeed(null);
    setEditor(null);
  }
  async function createWithAgent() {
    await desktop.startDraft(null);
    const key = draftKey(null, null, true);
    const prompt = t("scheduledCreation.workPrompt");
    const existing = desktop.getDraft(key);
    if (existing !== prompt && !existing.startsWith(`${prompt}\n\n`)) {
      desktop.updateDraft(key, existing ? `${prompt}\n\n${existing}` : prompt, {
        sync: true,
      });
    }
    onOpenWorkspace();
    toast.info(t("scheduledCreation.draftReady"));
  }
  function openSession(id: string) {
    onOpenWorkspace();
    void desktop.workspaceAction({ action: "open", sessionId: id });
  }
  return (
    <main
      className={`scheduled-task-page relative flex min-w-0 flex-1 flex-col overflow-hidden bg-background ${details && detailTask ? "scheduled-has-details" : ""}`}
      data-testid="scheduled-page"
    >
      {!sidebarOpen && (
        <button
          className={`${btnIcon} no-drag absolute left-5 top-5 z-10 enabled:cursor-pointer disabled:cursor-not-allowed!`}
          onClick={onOpenSidebar}
          aria-label={t("app.expandSidebar")}
          data-testid="sidebar-open"
        >
          <PanelLeftOpen size={16} />
        </button>
      )}
      <div className="scheduled-page-pane flex min-h-0 min-w-0 flex-1 flex-col">
        <header
          data-testid="scheduled-page-topbar"
          className="scheduled-window-bar drag-region"
        >
          <span className="sr-only">{t("scheduled.title")}</span>
        </header>
        <div
          data-testid="scheduled-page-content"
          className="scheduled-page-content"
        >
          <div
            data-testid="scheduled-page-title-row"
            className="scheduled-title-row"
          >
            <div className="min-w-0">
              <h1 className="scheduled-page-title">{t("scheduled.title")}</h1>
              <p className="scheduled-page-description">
                {t("scheduled.description")}
              </p>
            </div>
            {tasks.length > 0 && (
              <ScheduledCreateMenu
                onAgent={createWithAgent}
                onManual={createManually}
              />
            )}
          </div>
          <div className="scheduled-list-toolbar">
            <div
              className="scheduled-search-group"
              data-testid="scheduled-search-group"
            >
              <input
                className="field-input"
                data-testid="scheduled-search"
                aria-label={t("scheduled.search")}
                placeholder={t("scheduled.search")}
                value={filter.query}
                onChange={(event) =>
                  setFilter({ ...filter, query: event.target.value })
                }
              />
            </div>
            <div className="scheduled-filter-row">
              <ScheduledStatusFilter
                status={filter.status}
                counts={selected.counts}
                onSelect={(status) => setFilter({ ...filter, status })}
              />
              <ScheduledProjectFilter
                projects={projectFilters}
                value={filter.project}
                onChange={(project) => setFilter({ ...filter, project })}
              />
            </div>
          </div>

          <p className="sr-only" data-testid="scheduled-matched">
            {t("scheduled.matched", { count: selected.matchedCount })}
          </p>
          {!tasks.length ? (
            <div data-testid="scheduled-empty" className="scheduled-empty">
              <p className="text-[14px] font-medium leading-5 text-ui-body">
                {t("scheduled.emptyTitle")}
              </p>
              <p className="text-[12px] leading-[17px] text-ui-caption">
                {t("scheduledCreation.emptyHint")}
              </p>
              <ScheduledCreateMenu
                empty
                onAgent={createWithAgent}
                onManual={createManually}
              />
            </div>
          ) : !selected.items.length ? (
            <div
              data-testid="scheduled-no-match"
              className="mt-6 flex h-[144px] shrink-0 flex-col items-center justify-center gap-2 rounded-[12px] bg-subtle text-center"
            >
              <p className="text-[14px] font-medium leading-5 text-ui-body">
                {t("scheduled.noMatch")}
              </p>
              <p className="text-[12px] leading-[17px] text-ui-caption">
                {t("scheduled.noMatchHint")}
              </p>
              <button
                data-testid="scheduled-clear-filters"
                className={`${btnPrimary}`}
                onClick={() =>
                  setFilter({ query: "", project: "all", status: "all" })
                }
              >
                {t("scheduled.clearFilters")}
              </button>
            </div>
          ) : (
            <section
              className="scheduled-task-list"
              aria-label={t("scheduled.tasks")}
            >
              {selected.items.map((task) => (
                <ScheduledTaskRow
                  key={task.id}
                  task={task}
                  latest={selectTaskRuns(runs, task.id).find((run) => !runInFlight(run.status))}
                  activeRun={task.activeRunId ? runs.find((run) => run.taskId === task.id && run.id === task.activeRunId) : undefined}
                  unread={unread.byTask[task.id] ?? 0}
                  selected={details?.id === task.id}
                  pending={pending.has(task.id)}
                  onOpen={(tab) => setDetails({ id: task.id, tab })}
                  onEdit={() => edit(task)}
                  onDelete={() => setDeleting(task)}
                  onAction={act}
                />
              ))}
            </section>
          )}
        </div>
      </div>
      {error && (
        <p
          role="alert"
          className="fixed right-6 top-5 z-40 rounded-lg border border-status-danger bg-status-danger-bg px-4 py-3 text-sm text-status-danger shadow-lg"
        >
          {error}
        </p>
      )}
      {(feedback ||
        undoableDeletes.some(
          (deletion) => Date.parse(deletion.expiresAt) > clock,
        )) && (
        <div className="fixed bottom-8 left-1/2 z-40 flex max-w-[90vw] -translate-x-1/2 flex-col gap-2">
          {feedback && (
            <p
              role="status"
              data-testid="scheduled-feedback"
              className="flex h-[44px] w-[330px] items-center justify-center rounded-[12px] bg-ui-feedback-background px-3 text-[13px] text-ui-feedback-text shadow-lg"
            >
              {feedback}
            </p>
          )}
          {undoableDeletes
            .filter((deletion) => Date.parse(deletion.expiresAt) > clock)
            .map((deletion) => (
              <div
                key={deletion.id}
                className="flex h-[44px] w-[330px] items-center justify-between gap-3 rounded-[12px] bg-ui-feedback-background px-3 text-[13px] text-ui-feedback-text shadow-lg"
                data-testid="scheduled-undo"
              >
                <span role="status" className="min-w-0 flex-1 truncate">
                  {t("scheduled.deletedNotice", { name: deletion.taskName })}
                </span>
                <button
                  className="shrink-0 whitespace-nowrap rounded-[8px] px-2 py-1 text-[13px] font-medium text-ui-feedback-link hover:bg-surface/10 enabled:cursor-pointer disabled:cursor-not-allowed!"
                  disabled={pending.has(deletion.id)}
                  onClick={() =>
                    act({ action: "undoDelete", deleteId: deletion.id })
                  }
                >
                  {t("scheduled.undo")}
                </button>
              </div>
            ))}
        </div>
      )}
      {editor !== undefined && (
        <ScheduledTaskEditorDialog
          leaveRequestId={leaveRequestId}
          onLeaveDecision={(id, allow) => {
            if (externalLeaveId.current !== id) return;
            externalLeaveId.current = undefined;
            setLeaveRequestId(undefined);
            const resolve = leaveResolver.current;
            leaveResolver.current = null;
            if (allow) {
              setEditorDraftSeed(null);
              setEditor(undefined);
            }
            resolve?.(allow);
          }}
          task={editor}
          initialDraft={editorDraftSeed?.draft ?? null}
          onClose={() => {
            setEditorDraftSeed(null);
            setEditor(undefined);
          }}
          onPreview={(draft) => previewScheduledTask(desktop, draft)}
          onSave={(draft) =>
            saveScheduledTask(execute, editor, editorDraftSeed, draft)
          }
        />
      )}
      {details && detailTask && (
        <ScheduledTaskDetailsDialog
          key={details.runId ?? details.id}
          initialRunId={details.runId}
          onVisibleRun={visibleRun}
          task={detailTask}
          runs={runs}
          initialTab={details.tab}
          onAction={execute}
          onEdit={edit}
          onCopyAsIndependent={(task) => {
            setDetails(null);
            setEditorDraftSeed(repairDraftFromTask(task));
            setEditor(null);
          }}
          onDelete={setDeleting}
          onClose={() => setDetails(null)}
          onOpenSession={openSession}
        />
      )}
      {deleting && (
        <ScheduledConfirmDialog
          kind="delete"
          taskName={deleting.name}
          busy={pending.has(deleting.id)}
          onCancel={() => setDeleting(null)}
          onConfirm={() => {
            void execute({ action: "delete", taskId: deleting.id })
              .then(() => setDeleting(null))
              .catch(() => {});
          }}
        />
      )}
    </main>
  );
}
