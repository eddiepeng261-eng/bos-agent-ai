import { useMenuBounds } from "../ui/useMenuBounds";
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { FolderOpen } from "lucide-react";
import { useTranslation } from "react-i18next";

/** 文件行右键菜单：在 Finder 中展示当前文件，点击外部或按 Esc 关闭。 */
export function FileContextMenu({
  menu,
  sessionId,
  onClose,
  onReveal,
}: {
  menu: { x: number; y: number; path: string };
  sessionId: string | null;
  onClose: () => void;
  onReveal: () => void;
}) {
  const { t } = useTranslation();
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (event: MouseEvent) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);
  useMenuBounds(menuRef, true);
  return createPortal(
    <div
      ref={menuRef}
      className="bos-context-menu fixed z-[240] min-w-[176px]"
      role="menu"
      data-testid="file-context-menu"
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      style={{
        top: Math.max(8, Math.min(menu.y, window.innerHeight - 48)),
        left: Math.max(8, Math.min(menu.x, window.innerWidth - 192)),
      }}
    >
      <button
        type="button"
        role="menuitem"
        disabled={!sessionId}
        className="bos-context-menu-item"
        onClick={() => {
          onClose();
          onReveal();
        }}
      >
        <span className="bos-context-menu-icon">
          <FolderOpen size={14} aria-hidden="true" />
        </span>
        {t("projectFiles.revealInFinder")}
      </button>
    </div>,
    document.body,
  );
}
