import { animate, motion, useMotionValue } from "motion/react";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import type { AppRoute } from "../router";
import { uiMotion, useUiReducedMotion } from "../ui/motion";

/** Animate only the current surface. Routing and page lifetimes stay synchronous. */
export function PageTransition({
  page,
  children,
}: {
  page: AppRoute["page"];
  children: ReactNode;
}) {
  const reduced = useUiReducedMotion();
  const previousPage = useRef(page);
  const opacity = useMotionValue(1);
  const x = useMotionValue(0);
  useLayoutEffect(() => {
    const previous = previousPage.current;
    const changed = previous !== page;
    previousPage.current = page;
    // StartupStage owns the initial entrance and onboarding transitions. A
    // settings category or workspace mode change is not another page entrance.
    if (!changed || reduced || page === "onboarding") {
      opacity.jump(1);
      x.jump(0);
      return;
    }
    // Settings is a secondary destination: enter forward, return backward.
    // Keep just the current live page so routing does not duplicate Work owners.
    const direction = page === "settings" ? 1 : previous === "settings" ? -1 : 0;
    // Match the existing Work/Chat transition's restrained 4px travel.
    x.jump(direction * 4);
    const movement = animate(x, 0, { duration: uiMotion.enter, ease: uiMotion.ease });
    opacity.jump(0.72);
    const animation = animate(opacity, 1, {
      duration: uiMotion.enter,
      ease: uiMotion.ease,
    });
    return () => { animation.stop(); movement.stop(); };
  }, [page, reduced, opacity, x]);
  return (
    <motion.div data-page-transition={page} className="h-full w-full min-w-0" style={{ opacity, x }}>
      {children}
    </motion.div>
  );
}
