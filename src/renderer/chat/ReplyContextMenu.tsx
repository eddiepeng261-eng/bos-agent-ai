import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { CubeIcon } from "../ui/CubeIcon";
import { useTranslation } from "react-i18next";
import { useMenuBounds } from "../ui/useMenuBounds";

const REPLY_MENU_WIDTH = 176;
const REPLY_MENU_ITEM_HEIGHT = 32;
const REPLY_MENU_PAD = 8;

function clampReplyMenuPosition(
  x: number,
  y: number,
  itemCount: number,
): { top: number; left: number } {
  const height = itemCount * REPLY_MENU_ITEM_HEIGHT + 10;
  return {
    left: Math.min(
      Math.max(REPLY_MENU_PAD, x),
      Math.max(
        REPLY_MENU_PAD,
        window.innerWidth - REPLY_MENU_WIDTH - REPLY_MENU_PAD,
      ),
    ),
    top: Math.min(
      Math.max(REPLY_MENU_PAD, y),
      Math.max(REPLY_MENU_PAD, window.innerHeight - height - REPLY_MENU_PAD),
    ),
  };
}

function selectedTextIn(root: EventTarget | null): string {
  const selection = window.getSelection();
  if (!root || !(root instanceof Node) || !selection || selection.isCollapsed)
    return "";
  if (selection.rangeCount === 0) return "";
  const range = selection.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return "";
  return selection.toString();
}

/** 助手回复右键菜单：出现在鼠标位置，操作对象是当前选中的文案。 */
export function ReplyContextMenu({
  canAddToCurrent,
  onAddToCurrent,
  onAddToNew,
  children,
}: {
  canAddToCurrent: boolean;
  onAddToCurrent?: (text: string) => void;
  onAddToNew?: (text: string) => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const menuRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState({ top: 0, left: 0 });
  const [selected, setSelected] = useState("");
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      const target = event.target as Node;
      if (menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);
  useMenuBounds(menuRef, open);
  const items = [
    {
      icon: <CubeIcon name="copy" size={14} />,
      text: t("message.copy"),
      onClick: async () => {
        try {
          await navigator.clipboard.writeText(selected);
        } catch {
          /* 剪贴板不可用时静默失败，不打断阅读。 */
        }
      },
    },
    {
      icon: <CubeIcon name="chat" size={14} />,
      text: t("message.addToCurrentChat"),
      disabled: !canAddToCurrent || !onAddToCurrent,
      title: canAddToCurrent ? undefined : t("message.addToCurrentDisabled"),
      onClick: () => onAddToCurrent?.(selected),
    },
    {
      icon: <CubeIcon name="pencil-to-square" size={14} />,
      text: t("message.addToNewChat"),
      disabled: !onAddToNew,
      onClick: () => onAddToNew?.(selected),
    },
  ];
  return (
    <div
      className="flex w-full min-w-0 flex-col self-stretch"
      onContextMenu={(event) => {
        const next = selectedTextIn(event.currentTarget);
        if (!next.trim()) return;
        event.preventDefault();
        event.stopPropagation();
        setSelected(next);
        setPos(
          clampReplyMenuPosition(event.clientX, event.clientY, items.length),
        );
        setOpen(true);
      }}
    >
      {children}
      {open &&
        createPortal(
          <div
            ref={menuRef}
            className="bos-context-menu fixed z-[240] min-w-[176px]"
            role="menu"
            data-testid="reply-context-menu"
            onContextMenu={(event) => event.preventDefault()}
            style={{ top: pos.top, left: pos.left }}
          >
            {items.map((item) => (
              <button
                key={item.text}
                type="button"
                role="menuitem"
                disabled={item.disabled}
                title={item.title}
                className="bos-context-menu-item"
                onClick={() => {
                  setOpen(false);
                  void item.onClick();
                }}
              >
                <span className="bos-context-menu-icon">{item.icon}</span>
                {item.text}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </div>
  );
}
