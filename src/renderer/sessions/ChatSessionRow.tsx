import { useTranslation } from "react-i18next";
import { FolderInput } from "lucide-react";
import type { SessionSummary } from "../../shared/workspace";
import type { DesktopController } from "../useDesktop";
import { CubeIcon } from "../ui/CubeIcon";
import { ContextMenuIcon } from "../ui/ContextMenuIcon";
import {
  CompactMessageTitle,
  compactMessageTitleText,
} from "../chat/CompactMessageTitle";
import { SidebarSessionStatus } from "./SidebarSessionStatus";
import type { SdkDisplayStatus } from "../../shared/sdk-conversation-status";
import { RowMenuButton } from "./RowMenuButton";
import type { ChatEditTarget } from "./ChatEditDialog";
import type { ChatDeleteTarget } from "./ChatDeleteDialog";

/** Local session row; directory paging and SDK handoff remain with the list. */
export function ChatSessionRow({
  session: s,
  title,
  selected,
  pinned,
  feedId,
  desktop,
  status,
  unread,
  onOpen,
  onEdit,
  onDelete,
  onMove,
}: {
  session: SessionSummary;
  title: string;
  selected: boolean;
  pinned: boolean;
  feedId?: string;
  desktop: DesktopController;
  status?: SdkDisplayStatus | null;
  unread?: boolean;
  onOpen: (session: SessionSummary) => void;
  onEdit: (target: ChatEditTarget) => void;
  onDelete: (target: ChatDeleteTarget) => void;
  onMove: (session: SessionSummary) => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      className={`group relative flex w-full min-w-0 items-center gap-0.5 rounded-md ${
        selected ? "bg-default" : "hover:bg-default-hover"
      }`}
      data-chat-session={s.id}
      data-sdk-feed-id={feedId}
    >
      <button
        type="button"
        className={`flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md border border-transparent bg-transparent py-[7px] pr-2 pl-[30px] text-left text-[14px] shadow-none transition-colors duration-150 hover:border-transparent hover:bg-transparent hover:shadow-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus active:border-transparent active:bg-transparent active:shadow-none ${
          selected ? "font-medium text-foreground" : "text-foreground"
        } enabled:cursor-pointer disabled:cursor-not-allowed!`}
        aria-current={selected ? "page" : undefined}
        onClick={() => {
          onOpen(s);
        }}
        title={compactMessageTitleText(title)}
      >
        <CompactMessageTitle
          text={title}
          className="min-w-0 flex-1 text-[14px] font-normal"
        />
        <SidebarSessionStatus status={status} unread={unread} />
      </button>
      <RowMenuButton
        contextTarget="[data-chat-session]"
        label={t("sessionList.sessionActionsAria", { title: title })}
        items={[
          {
            icon: <ContextMenuIcon name="rename" />,
            text: t("sessionList.rename"),
            onClick: () => {
              onEdit({ kind: "chat", id: s.id, name: title });
            },
          },
          {
            icon: pinned ? (
              <CubeIcon name="pin-slash" size={14} />
            ) : (
              <ContextMenuIcon name="pin" />
            ),
            text: t(pinned ? "sessionList.unpin" : "sessionList.pin"),
            onClick: () => {
              const feed = feedId ? { id: feedId } : undefined;
              void desktop.workspaceAction(
                feed
                  ? {
                      action: "updateSdkFeed",
                      feedId: feed.id,
                      change: { pinned: !pinned },
                    }
                  : {
                      action: "setPinned",
                      target: { kind: "session", sessionId: s.id },
                      pinned: !pinned,
                    },
              );
            },
          },
          {
            icon: <CubeIcon name="archive" size={14} />,
            text: t("chatMode.archive"),
            danger: true,
            onClick: () =>
              void desktop.workspaceAction({
                action: "archive",
                sessionId: s.id,
              }),
          },
          {
            icon: <CubeIcon name="trash-bin" size={14} />,
            text: t("chatMode.delete"),
            danger: true,
            onClick: () => {
              const feed = feedId ? { id: feedId } : undefined;
              onDelete({
                kind: feed ? "sdk" : "chat",
                id: feed?.id ?? s.id,
                name: title,
              });
            },
          },
          ...(s.chatGroupId != null
            ? [
                {
                  icon: <FolderInput size={14} />,
                  text: t("chatMode.ungrouped"),
                  onClick: () =>
                    void desktop.workspaceAction({
                      action: "setChatGroup",
                      sessionId: s.id,
                      groupId: null,
                    }),
                },
              ]
            : []),
          ...(desktop.workspace.chatGroups.length > 0
            ? [
                {
                  icon: <FolderInput size={14} />,
                  text: t("chatMode.moveTo"),
                  onClick: () => onMove(s),
                },
              ]
            : []),
        ]}
      />
    </div>
  );
}
