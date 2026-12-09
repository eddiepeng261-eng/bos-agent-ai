import { usePagedDirectory } from "../workspace-directory/PagedDirectory";
import { ContextMenuIcon } from "../ui/ContextMenuIcon";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { CubeIcon } from "../ui/CubeIcon";
import type {
  SdkConversationItem,
  SdkConversationList,
  SdkFeedChange,
} from "../../shared/sdk-conversations";
import type { AgentState } from "../../shared/agent";
import { RenameSessionDialog } from "./RenameSessionDialog";
import { RowMenuButton } from "./RowMenuButton";
import { conversationStatusIsExecuting } from "../chat/conversation-presentation";
import { SidebarSessionStatus } from "./SidebarSessionStatus";
import {
  CompactMessageTitle,
  compactMessageTitleText,
} from "../chat/CompactMessageTitle";

function SdkRow({
  item,
  selectedId,
  activity,
  onOpen,
  onChange,
  contextMenu,
  onDelete,
}: {
  item: SdkConversationItem;
  contextMenu?: boolean;
  onDelete?: (item: SdkConversationItem) => void;
  selectedId?: string;
  activity: Record<string, AgentState["status"]>;
  onOpen?: (id: string) => void;
  onChange?: (id: string, change: SdkFeedChange) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false),
    [error, setError] = useState(false),
    [saving, setSaving] = useState(false);
  const selected =
    !!item.runtimeSessionId && item.runtimeSessionId === selectedId;
  const running = conversationStatusIsExecuting(item.runtimeSessionId ? activity[item.runtimeSessionId] : undefined);
  const change = async (value: SdkFeedChange) => {
    setSaving(true);
    setError(false);
    try {
      if (!onChange) throw new Error("SDK unavailable");
      await onChange(item.id, value);
      setEditing(false);
    } catch {
      setError(true);
    } finally {
      setSaving(false);
    }
  };
  return (
    <div
      data-sdk-feed-id={item.id}
      className={`workspace-session-row group flex min-w-0 items-center rounded-md ${selected ? "bg-default" : "hover:bg-default-hover"}`}
    >
      <button
        type="button"
        className={`flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md border border-transparent bg-transparent py-[7px] pr-2 pl-7 text-left text-[14px] shadow-none hover:bg-transparent ${selected ? "font-medium text-foreground" : "text-muted hover:text-foreground"}`}
        title={compactMessageTitleText(item.name)}
        aria-current={selected ? "page" : undefined}
        onClick={() => onOpen?.(item.id)}
        onDoubleClick={() => {
          setEditing(true);
        }}
      >
        <CompactMessageTitle
          text={item.name || t("sessionLabels.unnamed")}
          className="min-w-0 flex-1"
        />
        <SidebarSessionStatus mode={item.kind} status={item.displayStatus} unread={item.unread} />
      </button>
      {editing && (
        <RenameSessionDialog
          title={item.name}
          maxLength={50}
          onSave={async (name) => {
            if (!onChange) throw new Error("SDK unavailable");
            await onChange(item.id, { name });
          }}
          onClose={() => setEditing(false)}
        />
      )}
      <RowMenuButton
        contextTarget={contextMenu ? "[data-sdk-feed-id]" : undefined}
        label={t("sessionList.sessionActionsAria", { title: item.name })}
        items={[
          {
            icon: item.pinned ? (
              <CubeIcon name="pin-slash" size={14} />
            ) : (
              <ContextMenuIcon name="pin" />
            ),
            text: t(item.pinned ? "sessionList.unpin" : "sessionList.pin"),
            disabled: saving,
            onClick: () => void change({ pinned: !item.pinned }),
          },
          {
            icon: <ContextMenuIcon name="rename" />,
            text: t("sessionList.rename"),
            // 名称与会话执行互不影响，运行中也允许改名。
            disabled: saving,
            title: running
              ? t("sessionList.renameDuringRun")
              : t("sessionList.renameDoubleClickHint"),
            onClick: () => {
              setEditing(true);
            },
          },
          ...(onDelete
            ? [
                {
                  icon: <CubeIcon name="trash-bin" size={14} />,
                  text: t("chatMode.delete"),
                  danger: true,
                  disabled: saving,
                  onClick: () => onDelete(item),
                },
              ]
            : []),
          {
            icon: <CubeIcon name="archive" size={14} />,
            text: t("sessionList.archiveChat"),
            disabled: saving || running,
            onClick: () => void change({ archived: true }),
          },
        ]}
      />
      {error && (
        <span role="alert" className="text-xs text-danger">
          SDK: {t("app.operationFailed")}
        </span>
      )}
    </div>
  );
}
export function SdkConversationRows(props: {
  contextMenu?: boolean;
  onDelete?: (item: SdkConversationItem) => void;
  items: readonly SdkConversationItem[];
  query?: string;
  selectedId?: string;
  activity: Record<string, AgentState["status"]>;
  onOpen?: (id: string) => void;
  onChange?: (id: string, change: SdkFeedChange) => Promise<void>;
}) {
  const needle = props.query?.trim().toLowerCase();
  return (
    <>
      {props.items
        .filter((item) => !needle || item.name.toLowerCase().includes(needle))
        .map((item) => (
          <SdkRow
            key={item.id}
            item={item}
            selectedId={props.selectedId}
            activity={props.activity}
            onOpen={props.onOpen}
            onChange={props.onChange}
            contextMenu={props.contextMenu ?? true}
            onDelete={props.onDelete}
          />
        ))}
    </>
  );
}
export function SdkConversationFeedback({
  list,
  retry,
}: {
  list: SdkConversationList | undefined;
  retry: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const paged = usePagedDirectory();
  const status = paged
    ? paged.error || paged.snapshot?.lists.some((item) => item.error)
      ? "error"
      : !paged.snapshot
        ? "loading"
        : "ready"
    : list?.status;
  if (!status || status === "ready") return null;
  return (
    <p
      className="workspace-empty-hint"
      role={status === "error" ? "alert" : "status"}
      data-testid="sdk-conversation-status"
    >
      {t(
        status === "error"
          ? "sessionList.conversationsLoadFailed"
          : "sessionList.conversationsLoading",
      )}
      {status === "error" && (
        <button
          type="button"
          onClick={() =>
            paged ? paged.model.refresh() : void retry().catch(() => {})
          }
        >
          {t("sessionList.retryProjects")}
        </button>
      )}
    </p>
  );
}
