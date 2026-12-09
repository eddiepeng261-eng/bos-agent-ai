import { useState } from "react";
import { useTranslation } from "react-i18next";
import { CubeIcon } from "../ui/CubeIcon";
import type { AgentStateView } from "../../shared/agent";
import { WorkspaceIcon } from "../WorkspaceIcon";
import { RowMenuButton } from "../sessions/RowMenuButton";
import { RenameSessionDialog } from "../sessions/RenameSessionDialog";
import { btnIcon } from "../ui";
import { CompactMessageTitle } from "./CompactMessageTitle";
import {
  conversationStatusKey,
  conversationStatusTone,
} from "./conversation-presentation";

/** Shared Cube header. All commands still belong to the current conversation. */
export function WorkspaceConversationHeader({
  title,
  projectName,
  status,
  sidebarOpen,
  onToggleSidebar,
  onOpenPanel,
  onRename,
  renameMaxLength = 120,
  onArchive,
  archiveDisabled = false,
  chat = false,
}: {
  title: string;
  projectName?: string;
  status?: AgentStateView["status"];
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  onOpenPanel?: () => void;
  onRename?: (name: string) => Promise<void>;
  renameMaxLength?: number;
  onArchive?: () => void;
  archiveDisabled?: boolean;
  chat?: boolean;
}) {
  const { t } = useTranslation();
  const [renaming, setRenaming] = useState(false);
  return (
    <header
      className={
        chat
          ? `chat-titlebar drag-region ${title ? "chat-titlebar-populated" : ""}`
          : "workspace-conversation-header-shell drag-region"
      }
      data-testid="workspace-conversation-header"
    >
      <div
        className={`workspace-conversation-header ${
          sidebarOpen
            ? "workspace-conversation-sidebar-open"
            : "workspace-conversation-sidebar-closed"
        }`}
      >
        {!sidebarOpen && (
          <button
            type="button"
            className={`${btnIcon} workspace-sidebar-expand-button no-drag`}
            onClick={onToggleSidebar}
            aria-label={t("app.expandSidebar")}
            aria-expanded={false}
            data-testid="sidebar-open"
          >
            <WorkspaceIcon name="collapse" />
          </button>
        )}
        <div className="workspace-conversation-leading min-w-0">
          {title && (
            <CompactMessageTitle
              text={title}
              className="workspace-conversation-title"
            />
          )}
          {title && projectName && (
            <span
              className="workspace-conversation-project"
              title={t("sidebar.currentProject", { name: projectName })}
              data-testid="workspace-conversation-project"
            >
              {t("sidebar.currentProject", { name: projectName })}
            </span>
          )}
          {onRename && (
            <div className="cube-conversation-menu no-drag">
              <RowMenuButton
                label={t("sessionList.sessionActionsAria", { title })}
                triggerIcon={<WorkspaceIcon name="more" />}
                items={[
                  {
                    icon: <WorkspaceIcon name="newTask" />,
                    text: t("sessionList.rename"),
                    onClick: () => setRenaming(true),
                  },
                  ...(onArchive
                    ? [
                        {
                          icon: <CubeIcon name="archive" size={16} />,
                          text: t("sessionList.archiveChat"),
                          disabled: archiveDisabled,
                          title: archiveDisabled
                            ? t("sessionList.archiveAfterRun")
                            : undefined,
                          onClick: onArchive,
                        },
                      ]
                    : []),
                ]}
              />
            </div>
          )}
          {status && (
            <span
              className={`conversation-header-status conversation-header-status-${conversationStatusTone(status)}`}
              role="status"
            >
              {t(conversationStatusKey(status))}
            </span>
          )}
        </div>
        {onOpenPanel && (
          <button
            type="button"
            className={`${btnIcon} no-drag workspace-conversation-panel-toggle`}
            onClick={onOpenPanel}
            aria-label={t("task.rightPanelAria")}
            aria-expanded={false}
            data-testid="tree-toggle"
          >
            <WorkspaceIcon name="inspector" />
          </button>
        )}
      </div>
      {renaming && onRename && (
        <RenameSessionDialog
          title={title}
          maxLength={renameMaxLength}
          onSave={onRename}
          onClose={() => setRenaming(false)}
        />
      )}
    </header>
  );
}
