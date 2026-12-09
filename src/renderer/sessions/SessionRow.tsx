import { memo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AgentState } from "../../shared/agent";
import {
  displaySourceName,
  type PinTarget,
  type SessionSummary,
} from "../../shared/workspace";
import { WorkspaceIcon } from "../WorkspaceIcon";
import {
  CompactMessageTitle,
  compactMessageTitleText,
} from "../chat/CompactMessageTitle";
import { useSessionDisplayLabels } from "../i18n";
import { ContextMenuIcon } from "../ui/ContextMenuIcon";
import { CubeIcon } from "../ui/CubeIcon";
import { RenameSessionDialog } from "./RenameSessionDialog";
import { RowMenuButton } from "./RowMenuButton";

/** Local/draft rows own controls; SDK rows own persisted status presentation. */
export const SessionRow = memo(
  function SessionRow({
    item,
    selected,
    status,
    title,
    onOpen,
    onArchive,
    onDelete,
    onRename,
    pinned,
    onPin,
    nested = true,
    showFolderIcon = !nested,
    pending = false,
  }: {
    item: SessionSummary;
    nested?: boolean;
    showFolderIcon?: boolean;
    pending?: boolean;
    pinned: boolean;
    onPin: (target: PinTarget, pinned: boolean) => void;
    selected: boolean;
    status: AgentState["status"] | undefined;
    title: string;
    onOpen: (id: string) => void;
    onArchive: (id: string) => void;
    onDelete?: (id: string) => void;
    onRename: (id: string, name: string) => void | Promise<void>;
  }) {
    const { t } = useTranslation();
    const labels = useSessionDisplayLabels();
    const running =
      status !== undefined &&
      status !== "failed" &&
      status !== "settled" &&
      status !== "stopped";
    const [editing, setEditing] = useState(false);
    return (
      <div
        data-pending-session={pending ? item.id : undefined}
        className={`workspace-session-row ${nested ? "" : "workspace-session-loose"} group flex w-full min-w-0 items-center gap-0.5 rounded-md ${
          selected ? "bg-default" : "hover:bg-default-hover"
        }`}
      >
        <button
          className={`flex min-w-0 flex-1 cursor-pointer flex-row items-center gap-2 rounded-md border border-transparent bg-transparent py-[7px] pr-2 pl-7 text-left text-[14px] shadow-none transition-colors duration-150 hover:border-transparent hover:bg-transparent hover:shadow-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus active:border-transparent active:bg-transparent active:shadow-none ${
            selected
              ? "font-medium text-foreground"
              : "text-muted hover:text-foreground"
          } enabled:cursor-pointer disabled:cursor-not-allowed!`}
          onClick={() => onOpen(item.id)}
          onDoubleClick={() => {
            setEditing(true);
          }}
          aria-current={selected ? "page" : undefined}
          title={
            item.sourceName
              ? t("sessionList.fromSource", {
                  source: displaySourceName(item.sourceName, labels),
                })
              : compactMessageTitleText(title)
          }
        >
          {showFolderIcon && <WorkspaceIcon name="folder" />}
          <CompactMessageTitle
            text={title}
            className="min-w-0 flex-1 text-[14px] font-normal"
          />
          {item.expertSnapshot?.name && (
            <span className="max-w-[72px] shrink-0 overflow-hidden text-ellipsis whitespace-nowrap text-[10px] font-medium text-muted">
              {item.expertSnapshot.name}
            </span>
          )}
        </button>
        {editing && (
          <RenameSessionDialog
            title={title}
            onSave={(name) => onRename(item.id, name)}
            onClose={() => setEditing(false)}
          />
        )}
        <RowMenuButton
          contextTarget=".workspace-session-row"
          label={t("sessionList.sessionActionsAria", { title })}
          items={[
            ...(onDelete
              ? [
                  {
                    icon: <CubeIcon name="trash-bin" size={14} />,
                    text: t("chatMode.delete"),
                    danger: true,
                    onClick: () => onDelete(item.id),
                  },
                ]
              : []),
            {
              icon: pinned ? (
                <CubeIcon name="pin-slash" size={14} />
              ) : (
                <ContextMenuIcon name="pin" />
              ),
              text: t(pinned ? "sessionList.unpin" : "sessionList.pin"),
              onClick: () =>
                onPin({ kind: "session", sessionId: item.id }, !pinned),
            },
            {
              icon: <ContextMenuIcon name="rename" />,
              text: t("sessionList.rename"),
              // 重命名只改名称，不触碰运行中的进程，执行中同样可用。
              title: running
                ? t("sessionList.renameDuringRun")
                : t("sessionList.renameDoubleClickHint"),
              onClick: () => {
                setEditing(true);
              },
            },
            {
              icon: <CubeIcon name="archive" size={14} />,
              text: t("sessionList.archiveChat"),
              disabled: running,
              title: running ? t("sessionList.archiveAfterRun") : undefined,
              onClick: () => onArchive(item.id),
            },
          ]}
        />
      </div>
    );
  },
  (previous, next) => {
    return (
      previous.item.id === next.item.id &&
      previous.item.sourceName === next.item.sourceName &&
      previous.item.expertSnapshot?.name === next.item.expertSnapshot?.name &&
      previous.selected === next.selected &&
      previous.status === next.status &&
      previous.title === next.title &&
      previous.pinned === next.pinned &&
      previous.nested === next.nested &&
      previous.showFolderIcon === next.showFolderIcon &&
      previous.pending === next.pending &&
      previous.onDelete === next.onDelete
    );
  },
);
