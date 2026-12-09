import { useEffect, useRef, useState } from "react";

/**
 * 面板之间的竖向拖动分割线。
 *
 * - 指针拖动：按住后水平拖动，实时回调 `onResize`（已按 min/max 收敛）。
 *   `invert` 用于面板在分割线右侧的场景（向左拖 = 变宽）。
 * - 键盘：聚焦后 ←/→ 以 16px（Shift 为 48px）步进调整，满足键盘可达性。
 * - 拖动期间锁定 body 光标并禁用文本选择，避免快速拖动时光标飘走、
 *   聊天区被意外选中。
 */
export function PanelResizer({
  label,
  width,
  min,
  max,
  invert = false,
  onResize,
  onDraggingChange,
  testId,
  className,
}: {
  label: string;
  /** 相邻面板的当前宽度（px），作为拖动/键盘调整的基准。 */
  width: number;
  min: number;
  max: number;
  /** 面板位于分割线右侧时为 true：指针向左移动表示加宽。 */
  invert?: boolean;
  onResize: (width: number) => void;
  onDraggingChange?: (dragging: boolean) => void;
  testId?: string;
  /** 附加类名，例如负 margin 把拖动条压到相邻面板边框上以消除空隙。 */
  className?: string;
}) {
  const drag = useRef<{ startX: number; startWidth: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const clamp = (value: number) =>
    Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : width;
  useEffect(() => {
    if (!dragging) return;
    const previousCursor = document.body.style.cursor;
    const previousUserSelect = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    return () => {
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousUserSelect;
      onDraggingChange?.(false);
    };
  }, [dragging, onDraggingChange]);
  const endDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    drag.current = null;
    setDragging(false);
    onDraggingChange?.(false);
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // 指针捕获已随抬起释放，忽略。
    }
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={Math.round(width)}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      data-testid={testId}
      data-dragging={dragging || undefined}
      className={`panel-resizer group relative h-full w-[6px] shrink-0 cursor-col-resize touch-none select-none bg-transparent outline-none ${
        dragging ? "is-dragging" : ""
      } ${className ?? ""}`}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { startX: event.clientX, startWidth: width };
        setDragging(true);
        onDraggingChange?.(true);
      }}
      onPointerMove={(event) => {
        const state = drag.current;
        if (!state) return;
        const delta = event.clientX - state.startX;
        onResize(clamp(state.startWidth + (invert ? -delta : delta)));
      }}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const step = event.shiftKey ? 48 : 16;
        const direction =
          (event.key === "ArrowRight" ? 1 : -1) * (invert ? -1 : 1);
        onResize(clamp(width + direction * step));
      }}
    />
  );
}
