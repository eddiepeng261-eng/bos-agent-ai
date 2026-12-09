import { useCallback, useEffect, useRef } from "react";
import { useStore } from "zustand";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import type { DesktopController } from "../../useDesktop";
import type { AgentState } from "../../../shared/agent";
import { draftKey } from "../../../shared/workspace";
import { useUpdateDraft } from "../../updates/useUpdateDraft";
import { scheduleUpdateDraftSave } from "../../updates/recovery";
import {
  FIRST_TASK_CATEGORIES,
  firstTaskPrompt,
  firstTaskCanBeShown,
  firstTaskCategorySchema,
  type FirstTaskCategory,
} from "./model";
import type { FirstTaskGuideController } from "./FirstTaskGuide";

export function useFirstTaskOnboarding(
  desktop: DesktopController,
  {
    draftActive,
    sessionId,
    projectBound,
    hasResources,
    runStartedAt,
    status,
    onCreateProject,
  }: {
    draftActive: boolean;
    sessionId?: string;
    projectBound: boolean;
    hasResources: boolean;
    runStartedAt: number | null;
    status: AgentState["status"];
    onCreateProject: () => void;
  },
) {
  const { t } = useTranslation();
  const [category, setCategory] = useUpdateDraft(
    "first-task-category",
    firstTaskCategorySchema,
    null,
  );
  const [hadSelectedMaterials, setHadSelectedMaterials] = useUpdateDraft(
    "first-task-had-materials",
    z.boolean(),
    false,
  );
  const [requestConfirmed, setRequestConfirmed] = useUpdateDraft(
    "first-task-request-confirmed",
    z.boolean(),
    false,
  );
  const previousHasResources = useRef(hasResources);
  const onboarding = desktop.workspace.onboarding;
  const projectStatus = useStore(desktop.projectStore, (state) => state.status);
  const projectSource = useStore(desktop.projectStore, (state) => state.source);
  const projects = useStore(desktop.projectStore, (state) => state.items);
  const sdkConversations = useStore(
    desktop.projectStore,
    (state) => state.sdkConversations,
  );
  const eligible = firstTaskCanBeShown({
    firstTask: onboarding.firstTask,
    replay: onboarding.firstTaskReplay,
    status: projectStatus,
    source: projectSource,
    sessions: desktop.workspace.sessions,
    archivedSessions: desktop.workspace.archivedSessions,
    projects: desktop.workspace.projects,
    namedProjects: projects,
    sdkConversations,
  });
  const visible = Boolean(draftActive && !sessionId && eligible);
  const statusWrite = useRef<string | null>(null);
  const saveStatus = useCallback(
    async (status: {
      firstTask?: "active" | "skipped" | "started";
      firstTaskReplay?: boolean;
    }) => {
      const saved = await desktop.workspaceAction({
        action: "setOnboarding",
        onboarding: status,
      });
      if (!saved) throw new Error(t("firstTask.saveFailed"));
    },
    [desktop, t],
  );

  useEffect(() => {
    if (previousHasResources.current === hasResources) return;
    previousHasResources.current = hasResources;
    setHadSelectedMaterials(hasResources);
    scheduleUpdateDraftSave();
  }, [hasResources, setHadSelectedMaterials]);

  useEffect(() => {
    if (visible) scheduleUpdateDraftSave();
  }, [visible]);

  useEffect(() => {
    if (
      onboarding.firstTaskReplay ||
      onboarding.firstTask !== "pending" ||
      !eligible
    )
      return;
    if (
      statusWrite.current === "active" ||
      statusWrite.current === "active-failed" ||
      statusWrite.current === "skipping"
    )
      return;
    statusWrite.current = "active";
    void saveStatus({ firstTask: "active" }).catch((error) => {
      if (statusWrite.current === "active") statusWrite.current = "active-failed";
      desktop.failure(error);
    });
  }, [
    onboarding.firstTask,
    onboarding.firstTaskReplay,
    eligible,
    desktop,
    saveStatus,
  ]);

  useEffect(() => {
    const replay = onboarding.firstTaskReplay === true;
    if ((!replay && onboarding.firstTask !== "active") || !sessionId) return;
    const writeKey = `started:${sessionId}`;
    if (
      statusWrite.current === "skipping" ||
      statusWrite.current === writeKey ||
      statusWrite.current === `${writeKey}:failed`
    )
      return;
    const actuallyStarted =
      runStartedAt !== null ||
      status === "running" ||
      status === "waiting_input" ||
      status === "settled";
    if (!actuallyStarted) return;
    statusWrite.current = writeKey;
    setRequestConfirmed(false);
    scheduleUpdateDraftSave();
    void saveStatus(
      replay ? { firstTaskReplay: false } : { firstTask: "started" },
    ).catch((error) => {
      statusWrite.current = `${writeKey}:failed`;
      desktop.failure(error);
    });
  }, [
    onboarding.firstTask,
    onboarding.firstTaskReplay,
    sessionId,
    runStartedAt,
    status,
    desktop,
    saveStatus,
    setRequestConfirmed,
  ]);

  const example = FIRST_TASK_CATEGORIES.flatMap(({ id, prompts }) =>
    prompts.map((index) => ({ id, index })),
  ).find(
    ({ id, index }) =>
      desktop.draft &&
      t(firstTaskPrompt(id, index)) ===
        desktop.getDraft(
          draftKey(
            desktop.draft.cwd,
            desktop.draft.projectId,
            desktop.draft.unbound,
          ),
        ),
  );
  const guide: FirstTaskGuideController | undefined = visible
    ? {
        category,
        requestConfirmed,
        suggestedProjectName: example
          ? t(`firstTask.exampleLabels.${example.id}.${example.index}`)
          : undefined,
        projectLabel:
          projects.find((project) => project.id === desktop.draft?.projectId)
            ?.name ||
          desktop.draft?.cwd ||
          undefined,
        onContinue: () => {
          setRequestConfirmed(true);
          scheduleUpdateDraftSave();
        },
        onEditRequest: () => {
          setRequestConfirmed(false);
          scheduleUpdateDraftSave();
        },
        materialsNeedReadding: hadSelectedMaterials && !hasResources,
        projectBound,
        onCategoryChange: (value: FirstTaskCategory | null) => {
          setCategory(value);
          scheduleUpdateDraftSave();
        },
        onPickPrompt: (prompt) => {
          const draft = desktop.draft;
          if (!draft) return;
          desktop.updateDraft(
            draftKey(draft.cwd, draft.projectId, draft.unbound),
            prompt,
            { sync: true, persist: true },
          );
        },
        onCreateProject,
        onSkip: async () => {
          if (statusWrite.current === "skipping") return;
          const previousWrite = statusWrite.current;
          statusWrite.current = "skipping";
          try {
            const { firstTask, firstTaskReplay } = onboarding;
            await saveStatus({
              ...(firstTask === "pending" || firstTask === "active"
                ? { firstTask: "skipped" }
                : {}),
              ...(firstTaskReplay ? { firstTaskReplay: false } : {}),
            });
            setCategory(null);
            setRequestConfirmed(false);
            scheduleUpdateDraftSave();
          } catch (error) {
            desktop.failure(error);
          } finally {
            statusWrite.current = previousWrite;
          }
        },
      }
    : undefined;

  return { visible, guide };
}
