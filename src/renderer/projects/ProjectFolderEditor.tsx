import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { projectName } from "../../shared/workspace";
import type { DesktopController } from "../useDesktop";
import { saveProjectEdit, type ProjectEditTarget } from "./edit-project";
import { EditProjectDialog } from "./EditProjectDialog";

export function ProjectFolderEditor({
  target,
  desktop,
  onClose,
}: {
  target: { projectId: string | null; cwd: string | null };
  desktop: Pick<
    DesktopController,
    | "projectStore"
    | "workspaceAction"
    | "projectFolderAccess"
    | "draft"
    | "startDraftProject"
  >;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const project = useStore(desktop.projectStore, (state) =>
    state.items.find((item) => item.id === target.projectId),
  );
  const baseline = useRef<ProjectEditTarget>({
    ...target,
    name: project?.name ?? (target.cwd ? projectName(target.cwd) : ""),
    cwd: project ? (project.cwd ?? null) : target.cwd,
    sourceFolders: project?.sourceFolders,
  });
  return (
    <EditProjectDialog
      initial={baseline.current}
      chooseDirectory={desktop.projectFolderAccess.chooseDirectory}
      onClose={onClose}
      onSave={async (name, cwd, sourceFolders) => {
        const current = desktop.projectStore
          .getState()
          .items.find((item) => item.id === baseline.current.projectId);
        if (
          baseline.current.projectId &&
          (!current ||
            (current.cwd ?? null) !== baseline.current.cwd ||
            current.name !== baseline.current.name ||
            JSON.stringify(current.sourceFolders) !==
              JSON.stringify(baseline.current.sourceFolders))
        )
          throw new Error(t("editProject.changed"));
        const previousCwd = baseline.current.cwd;
        const saved = await saveProjectEdit({
          baseline: baseline.current,
          name,
          cwd,
          sourceFolders,
          trustDirectory: desktop.projectFolderAccess.trustDirectory,
          discardConfirmation: desktop.projectFolderAccess.discardConfirmation,
          command: desktop.workspaceAction,
          committed: (value) => {
            baseline.current = value;
          },
          failed: t("sessionList.projectActionFailed"),
          nameFailed: t("editProject.nameFailed"),
        });
        if (saved === false) return false;
        if (
          !target.projectId &&
          baseline.current.projectId &&
          desktop.draft?.cwd === previousCwd &&
          !desktop.draft.projectId &&
          !desktop.draft.unbound
        )
          await desktop.startDraftProject(baseline.current.projectId, cwd);
      }}
      onRemove={async () => {
        const saved = await desktop.workspaceAction(
          baseline.current.projectId
            ? {
                action: "removeNamedProject",
                projectId: baseline.current.projectId,
              }
            : { action: "removeProject", cwd: baseline.current.cwd! },
        );
        if (!saved) throw new Error(t("sessionList.projectActionFailed"));
      }}
    />
  );
}
