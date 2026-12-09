import { useEffect, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { btnIcon } from "../ui";
import { CubeIcon } from "../ui/CubeIcon";
import { WorkspaceIcon } from "../WorkspaceIcon";
import type { ComputerUseTargetInfo } from "../../shared/computer-use";
import type { RootAgentActivityTask } from "../../shared/orchestration";
import type { AttachmentPreviewTarget } from "../chat/attachment-preview";
import { taskDisplayName } from "../chat/orchestration-presentation";

export type PanelKind =
  | "browser"
  | "review"
  | "open-file"
  | "attachment"
  | "file"
  | "worker";

export type PanelTab = {
  id: string;
  kind: PanelKind;
  path?: string;
  /** Derived from the File owner; never persisted in panel navigation state. */
  dirty?: boolean;
  taskId?: string;
  targetId?: string;
  attachmentTarget?: AttachmentPreviewTarget;
  sdkEntry?: import("../../shared/subagent-sdk-history").SdkSubagentEntryLocator;
};

export function RightPanelTabBar({
  tabs,
  activeId,
  browserTargets,
  workerTasks,
  onActivate,
  onClose,
  onNew,
  onClosePanel,
}: {
  tabs: PanelTab[];
  activeId: string | null;
  browserTargets: readonly Readonly<ComputerUseTargetInfo>[];
  workerTasks: RootAgentActivityTask[];
  onActivate: (tab: PanelTab) => void;
  onClose: (id: string) => void;
  onNew: () => void;
  onClosePanel: () => void;
}) {
  const { t } = useTranslation();
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    strip.current
      ?.querySelector('[aria-selected="true"]')
      ?.parentElement?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeId]);
  const browserTabs = tabs.filter((tab) => tab.kind === "browser");
  const view = (entry: PanelTab): { label: string; icon: ReactNode } => {
    if (entry.kind === "browser") {
      const target = browserTargets.find(
        (item) => item.targetId === entry.targetId,
      );
      const browserIndex = browserTabs.findIndex((tab) => tab.id === entry.id);
      return {
        label:
          target?.title.trim() ||
          (target?.url && target.url !== "about:blank" ? target.url : "") ||
          (browserTabs.length > 1
            ? t("task.browserTabCount", { count: browserIndex + 1 })
            : t("task.browserTab")),
        icon: <CubeIcon name="earth" />,
      };
    }
    if (entry.kind === "review")
      return {
        label: t("task.reviewTab"),
        icon: <CubeIcon name="code-fork" />,
      };
    if (entry.kind === "open-file" || (entry.kind === "file" && entry.path))
      return {
        label: entry.path?.split(/[\\/]/).at(-1) ?? t("task.openFileTab"),
        icon: <CubeIcon name="file" />,
      };
    if (entry.kind === "attachment")
      return {
        label: entry.attachmentTarget?.attachment.name ?? t("attachment.title"),
        icon: <CubeIcon name="file" />,
      };
    if (entry.kind === "worker")
      return {
        label:
          entry.sdkEntry?.agentName?.trim() ||
          taskDisplayName(entry.sdkEntry ?? {}) ||
          taskDisplayName(workerTasks.find((item) => item.task.id === entry.taskId)?.task ?? {}) ||
          t("task.agentTab"),
        icon: <CubeIcon name="face-robot" />,
      };
    return { label: t("task.fileTab"), icon: <CubeIcon name="folder" /> };
  };

  return (
    <div className={`right-panel-toolbar ${tabs.length ? "" : "is-home"}`}>
      {tabs.length > 0 && (
        <div
          ref={strip}
          className="right-panel-tabs"
          role="tablist"
          aria-label={t("task.rightPanelAria")}
        >
          {tabs.map((entry) => {
            const item = view(entry);
            const active = activeId === entry.id;
            return (
              <div
                className={`right-panel-tab-entry ${active ? "is-active" : ""}`}
                key={entry.id}
              >
                <button
                  type="button"
                  role="tab"
                  data-panel-kind={entry.kind}
                  data-browser-target={entry.targetId}
                  title={entry.path ?? item.label}
                  aria-selected={active}
                  tabIndex={active || !activeId ? 0 : -1}
                  className={`right-panel-tab ${active ? "is-active" : ""} enabled:cursor-pointer disabled:cursor-not-allowed!`}
                  onClick={() => onActivate(entry)}
                  onKeyDown={(event) => {
                    const index = tabs.indexOf(entry);
                    const next =
                      event.key === "ArrowRight"
                        ? (index + 1) % tabs.length
                        : event.key === "ArrowLeft"
                          ? (index - 1 + tabs.length) % tabs.length
                          : event.key === "Home"
                            ? 0
                            : event.key === "End"
                              ? tabs.length - 1
                              : null;
                    if (next === null) return;
                    event.preventDefault();
                    onActivate(tabs[next]);
                    strip.current
                      ?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
                      [next]?.focus();
                  }}
                >
                  {item.icon}
                  {entry.dirty && (
                    <span
                      className="right-panel-tab-dirty"
                      aria-label={t("fileWorkbench.unsaved")}
                    >
                      ●
                    </span>
                  )}
                  <span className="right-panel-tab-label">{item.label}</span>
                </button>
                <button
                  type="button"
                  className="right-panel-tab-close enabled:cursor-pointer disabled:cursor-not-allowed!"
                  aria-label={t("task.closePanelTab", {
                    name: entry.path ?? item.label,
                  })}
                  title={t("task.closePanelTab", {
                    name: entry.path ?? item.label,
                  })}
                  onClick={(event) => {
                    event.stopPropagation();
                    onClose(entry.id);
                  }}
                >
                  <CubeIcon name="xmark" size={16} />
                </button>
              </div>
            );
          })}
        </div>
      )}
      {tabs.length > 0 && (
        <>
          <button
            type="button"
            className={`${btnIcon || ""} enabled:cursor-pointer disabled:cursor-not-allowed!`}
            aria-label={t("task.newPanelTab")}
            title={t("task.newPanelTab")}
            onClick={onNew}
          >
            <CubeIcon name="plus" />
          </button>
          <span className="right-panel-divider" />
        </>
      )}
      <button
        type="button"
        className={`${btnIcon || ""} enabled:cursor-pointer disabled:cursor-not-allowed!`}
        onClick={onClosePanel}
        aria-label={t("task.closeDetailsAria")}
        title={t("task.closeDetailsAria")}
      >
        <WorkspaceIcon name="inspector" size={16} />
      </button>
    </div>
  );
}
