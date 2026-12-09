import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useUiReducedMotion } from "../ui/motion";

/** One live panel; its containing surface resizes instead of replacing abruptly. */
export function ModelPickerPanel({
  panel,
  disabled,
  children,
}: {
  panel: "models" | "effort";
  disabled: boolean;
  children: ReactNode;
}) {
  const content = useRef<HTMLDivElement>(null);
  const reduced = useUiReducedMotion();
  const previousPanel = useRef(panel);
  const [entering, setEntering] = useState(false);
  useLayoutEffect(() => {
    setEntering(previousPanel.current !== panel && !reduced);
    previousPanel.current = panel;
  }, [panel, reduced]);
  const [height, setHeight] = useState<number>();
  useLayoutEffect(() => {
    const node = content.current;
    if (!node || disabled) return;
    // Measure layout, not the ancestor popover's temporary entrance scale.
    const measure = () => setHeight(node.offsetHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [panel, disabled]);
  if (disabled) return children;
  return (
    <div
      className="model-picker-panel-frame"
      style={{ height, overflow: "hidden" }}
    >
      <div
        key={panel}
        ref={content}
        className="model-picker-panel-content"
        data-entering={entering || undefined}
        onAnimationEnd={(event) => {
          if (event.target === event.currentTarget) setEntering(false);
        }}
        style={
          {
            "--panel-enter-x": panel === "models" ? "6px" : "-6px",
          } as CSSProperties
        }
      >
        {children}
      </div>
    </div>
  );
}
