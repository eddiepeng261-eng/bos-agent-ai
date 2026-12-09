import { useLayoutEffect, type RefObject } from "react";

/** Fit the rendered menu, including translated labels, inside the viewport. */
export function useMenuBounds(
  ref: RefObject<HTMLDivElement | null>,
  visible: boolean,
) {
  useLayoutEffect(() => {
    if (!visible) return;
    const fit = () => {
      const menu = ref.current;
      if (!menu) return;
      const rect = menu.getBoundingClientRect();
      menu.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - rect.width - 8))}px`;
      menu.style.top = `${Math.max(8, Math.min(rect.top, window.innerHeight - rect.height - 8))}px`;
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  });
}
