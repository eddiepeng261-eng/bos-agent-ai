import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { WorkspaceIcon } from "../WorkspaceIcon";
import { SidebarGroupContent } from "./SidebarGroupContent";
import type { ChatGroup } from "../../shared/chat";

const dragType = "application/x-bosagent-chat-group";

/** Only disclosure and drag feedback are local; Main owns the group's order. */
export function ChatSidebarGroup({
  group,
  rows,
  expanded,
  setExpanded,
  selectedSessionId,
  revealRequest,
  menu,
  onMove,
  onStep,
}: {
  group: ChatGroup;
  rows: readonly ReactNode[];
  expanded: boolean;
  setExpanded(open: boolean): void;
  selectedSessionId?: string;
  revealRequest?: number;
  menu: ReactNode;
  onMove?: (id: string, position: "before" | "after") => void;
  onStep?: (direction: "up" | "down") => void;
}) {
  const { t } = useTranslation();
  const reveal = useEffectEvent(() => setExpanded(true));
  useEffect(() => {
    if (selectedSessionId || revealRequest !== undefined) reveal();
  }, [revealRequest, selectedSessionId]);
  const [dropPosition, setDropPosition] = useState<"before" | "after" | null>(
    null,
  );
  return (
    <div data-chat-group={group.id} data-pinned={group.pinned || undefined}>
      <div
        className="group relative flex w-full min-w-0 items-center gap-0.5 rounded-md hover:bg-default-hover"
        data-chat-group-header
        onDragOver={(event) => {
          if (!onMove || !event.dataTransfer.types.includes(dragType)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          const rect = event.currentTarget.getBoundingClientRect();
          setDropPosition(
            event.clientY < rect.top + rect.height / 2 ? "before" : "after",
          );
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null))
            setDropPosition(null);
        }}
        onDrop={(event) => {
          const id = event.dataTransfer.getData(dragType);
          if (!id || !onMove) return;
          event.preventDefault();
          const rect = event.currentTarget.getBoundingClientRect();
          onMove(
            id,
            event.clientY < rect.top + rect.height / 2 ? "before" : "after",
          );
          setDropPosition(null);
        }}
      >
        {dropPosition && (
          <div
            aria-hidden="true"
            className={`pointer-events-none absolute inset-x-0 z-10 h-0.5 bg-accent ${dropPosition === "before" ? "top-0" : "bottom-0"}`}
          />
        )}
        <button
          type="button"
          draggable={!!onMove}
          data-chat-group-handle={group.id}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md border border-transparent bg-transparent py-[7px] pr-2 pl-2 text-left text-[14px] font-medium text-foreground shadow-none hover:border-transparent hover:bg-transparent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
          aria-expanded={expanded}
          aria-label={onMove ? t("chatMode.groupReorder", { name: group.name }) : group.name}
          onClick={() => setExpanded(!expanded)}
          onDragStart={(event) => {
            if (!onMove) return;
            event.dataTransfer.setData(dragType, group.id);
            event.dataTransfer.effectAllowed = "move";
          }}
          onDragEnd={() => setDropPosition(null)}
          onKeyDown={(event) => {
            if (!onStep || !event.altKey || !["ArrowUp", "ArrowDown"].includes(event.key))
              return;
            event.preventDefault();
            onStep(event.key === "ArrowUp" ? "up" : "down");
          }}
        >
          <WorkspaceIcon name={expanded ? "folderOpen" : "folder"} chat />
          <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-[14px]">
            {group.name}
          </span>
        </button>
        {menu}
      </div>
      <SidebarGroupContent expanded={expanded} className="chat-group-sessions">
        {rows}
      </SidebarGroupContent>
    </div>
  );
}
