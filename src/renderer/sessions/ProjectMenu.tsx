import { useTranslation } from "react-i18next";

import { CubeIcon } from "../ui/CubeIcon";
import { ContextMenuIcon } from "../ui/ContextMenuIcon";
import { RowMenuButton } from "./RowMenuButton";
import type { PinTarget, SessionSummary } from "../../shared/workspace";

export function ProjectMenu({
  project,
  pinned,
  onPin,
  onReveal,
  onRename,
  onChangeFolder,
  onRemove,
}: {
  pinned: boolean;
  onPin: (target: PinTarget, pinned: boolean) => void;
  project: {
    cwd: string | null;
    projectId: string | null;
    name: string;
    sessions: SessionSummary[];
  };
  onReveal: (cwd: string) => void;
  onRename: (key: string) => void;
  onChangeFolder?: (projectId: string | null, cwd: string | null) => void;
  onRemove: (key: string) => void;
}) {
  const key = project.projectId ?? project.cwd!;
  const named = project.projectId !== null;
  const { t } = useTranslation();
  return (
    <RowMenuButton
      contextTarget=".workspace-project-row"
      label={t("sessionList.projectActionsAria", { name: project.name })}
      items={[
        {
          icon: pinned ? <CubeIcon name="pin-slash" size={14} /> : <ContextMenuIcon name="pin" />,
          text: t(pinned ? "sessionList.unpin" : "sessionList.pin"),
          onClick: () =>
            onPin(
              named
                ? { kind: "project", projectId: project.projectId! }
                : { kind: "folder", cwd: project.cwd! },
              !pinned,
            ),
        },

        ...(named
          ? [
              {
                icon: <ContextMenuIcon name="rename" />,
                text: t("sessionList.rename"),
                onClick: () => onRename(key),
              },
            ]
          : []),
        ...(onChangeFolder
          ? [
              {
                icon: <CubeIcon name="folder-open" size={14} />,
                text: t("sessionList.changeFolder"),
                onClick: () => onChangeFolder(project.projectId, project.cwd),
              },
            ]
          : []),
        ...(project.cwd
          ? [
              {
                icon: <CubeIcon name="folder-open" size={14} />,
                text: t("sessionList.revealInFinder"),
                onClick: () => onReveal(project.cwd!),
              },
            ]
          : []),
        {
          icon: <CubeIcon name="trash-bin" size={14} />,
          text: t("sessionList.remove"),
          danger: true,
          onClick: () => onRemove(key),
        },
      ]}
    />
  );
}
