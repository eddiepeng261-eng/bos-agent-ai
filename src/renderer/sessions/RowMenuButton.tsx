import { useMenuBounds } from "../ui/useMenuBounds";
import { btnIcon } from "../ui";
import { useRef, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useIsPresent } from "motion/react";
import { CubeIcon } from "../ui/CubeIcon";
/** 悬停出现的行内菜单按钮：点击打开、点击外部或按 Esc 关闭。 */
export function RowMenuButton({
  label,
  items,
  contextTarget,
  triggerIcon,
}: {
  label: string;
  contextTarget?: string;
  triggerIcon?: React.ReactNode;
  items: {
    icon: React.ReactNode;
    text: string;
    disabled?: boolean;
    title?: string;
    danger?: boolean;
    onClick: () => void;
  }[];
}) {
  const present = useIsPresent();
  const wrapRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState({ top: 0, left: 0 });
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      const target = event.target as Node;
      // 菜单本体渲染在 portal 里，也算“内部”：mousedown 会先于 click
      // 到达，若不排除菜单，菜单项会在 click 之前随菜单一起被卸载，
      // 导致菜单项永远点不中（重命名/归档全部“点了没反应”）。
      if (
        wrapRef.current?.contains(target) ||
        menuRef.current?.contains(target)
      )
        return;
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
  useEffect(() => {
    if (!contextTarget || !present) return;
    const target = wrapRef.current?.closest<HTMLElement>(contextTarget);
    if (!target) return;
    const showContext = (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      setPos({ left: event.clientX, top: event.clientY });
      setOpen(true);
    };
    const showKeyboard = (event: KeyboardEvent) => {
      if (
        event.key !== "ContextMenu" &&
        !(event.shiftKey && event.key === "F10")
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      const rect = target.getBoundingClientRect();
      setPos({ left: rect.left, top: rect.bottom });
      setOpen(true);
    };
    target.addEventListener("contextmenu", showContext);
    target.addEventListener("keydown", showKeyboard);
    return () => {
      target.removeEventListener("contextmenu", showContext);
      target.removeEventListener("keydown", showKeyboard);
    };
  }, [contextTarget, present]);
  useMenuBounds(menuRef, open && present);
  const show = () => {
    const rect = wrapRef.current?.getBoundingClientRect();
    if (rect) {
      const width = 160;
      const height = items.length * 32 + 10;
      const left = Math.min(
        Math.max(8, rect.right - width + 30),
        window.innerWidth - width - 8,
      );
      const top =
        rect.bottom + 4 + height > window.innerHeight
          ? rect.top - height - 4
          : rect.bottom + 4;
      setPos({ top, left });
    }
    setOpen(true);
  };
  return (
    <div className="workspace-row-actions relative shrink-0" ref={wrapRef}>
      <button
        type="button"
        className={`${btnIcon} h-7 w-7 shrink-0 p-0 text-muted opacity-0 group-hover:opacity-100 focus-visible:opacity-100 enabled:hover:bg-default-hover enabled:hover:text-foreground aria-expanded:opacity-100 disabled:opacity-0 enabled:cursor-pointer disabled:cursor-not-allowed!`}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (open) setOpen(false);
          else show();
        }}
        title={label}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open && present}
      >
        {triggerIcon ?? <CubeIcon name="ellipsis" size={14} />}
      </button>
      {open &&
        present &&
        createPortal(
          <div
            ref={menuRef}
            className="bos-context-menu fixed z-[240] min-w-[160px]"
            onContextMenu={(event) => event.preventDefault()}
            role="menu"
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
                data-danger={item.danger || undefined}
                onClick={() => {
                  setOpen(false);
                  item.onClick();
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
