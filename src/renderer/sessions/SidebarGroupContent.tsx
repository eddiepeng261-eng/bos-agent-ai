import { AnimatePresence, motion, useIsPresent, usePresence } from "motion/react";
import { useEffectEvent, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from "react";

const reducedMotionQuery = "(prefers-reduced-motion: reduce)";
const readReducedMotion = () => window.matchMedia(reducedMotionQuery).matches;
const serverReducedMotion = () => false;
const subscribeReducedMotion = (notify: () => void) => {
  const query = window.matchMedia(reducedMotionQuery);
  query.addEventListener("change", notify);
  return () => query.removeEventListener("change", notify);
};
const useReducedMotion = () =>
  useSyncExternalStore(subscribeReducedMotion, readReducedMotion, serverReducedMotion);
const heightCurve = [0.22, 1, 0.36, 1] as const;
const heightTransition = { duration: 0.22, ease: heightCurve };
const opacityTransition = { duration: 0.12, ease: "easeOut" as const };

type BodyProps = { children: ReactNode; className?: string };

function GroupBody({
  children,
  className = "",
}: BodyProps) {
  const present = useIsPresent();
  const reducedMotion = useReducedMotion();
  return (
    <motion.div
      className="min-w-0 overflow-hidden"
      data-sidebar-disclosure-body=""
      inert={!present}
      aria-hidden={!present || undefined}
      initial={reducedMotion ? false : { height: 0, opacity: 0 }}
      animate={{ height: "auto", opacity: 1 }}
      exit={{ height: 0, opacity: 0 }}
      transition={{
        height: {
          ...heightTransition,
          duration: reducedMotion ? 0 : heightTransition.duration,
        },
        opacity: { ...opacityTransition, duration: reducedMotion ? 0 : opacityTransition.duration },
      }}
    >
      <div className={className}>{children}</div>
    </motion.div>
  );
}

/** Animate the part the user can see; release the virtual scroll height afterwards. */
function ViewportGroupBody({ children, className, initiallyOpen }: BodyProps & {
  initiallyOpen: boolean;
}) {
  const [present, remove] = usePresence();
  const finishExit = useEffectEvent(() => remove?.());
  const reducedMotion = useReducedMotion();
  const node = useRef<HTMLDivElement>(null);
  const open = useRef(initiallyOpen);
  const interrupted = useRef<{ height: number; opacity: number }>(undefined);

  useLayoutEffect(() => {
    const element = node.current;
    const content = element?.firstElementChild;
    if (!element || !content || (present && open.current)) return;
    if (reducedMotion) {
      open.current = present;
      interrupted.current = undefined;
      if (present) return;
      // Let AnimatePresence register the exit before completing it.
      let active = true;
      queueMicrotask(() => { if (active) finishExit(); });
      return () => { active = false; };
    }

    const scroller = element.closest<HTMLElement>(".workspace-sections");
    const viewport = scroller?.getBoundingClientRect();
    const top = element.getBoundingClientRect().top;
    const available = scroller && viewport
      ? Math.max(0, Math.min(scroller.clientHeight, viewport.top + scroller.clientTop + scroller.clientHeight - top))
      : innerHeight;
    const measure = () => Math.min(content.getBoundingClientRect().height, available);
    let target = present ? measure() : 0;
    const from = interrupted.current ?? (present
      ? { height: 0, opacity: 0 }
      : { height: measure(), opacity: 1 });
    open.current = false;
    interrupted.current = undefined;

    const fade = element.animate([{ opacity: from.opacity }, { opacity: present ? 1 : 0 }], {
      duration: opacityTransition.duration * 1000, easing: "ease-out", fill: "both",
    });
    const duration = heightTransition.duration * 1000;
    const deadline = performance.now() + duration;
    let active = true;
    const resize = (fromHeight: number, toHeight: number, remaining: number) => {
      const animation = element.animate(
        [{ maxHeight: `${fromHeight}px` }, { maxHeight: `${toHeight}px` }],
        { duration: remaining, easing: `cubic-bezier(${heightCurve.join(",")})`, fill: "both" },
      );
      void animation.finished.then(() => {
        if (!active || height !== animation) return;
        observer.disconnect();
        if (present) {
          open.current = true;
          animation.cancel();
          fade.cancel();
        } else finishExit();
      }, () => { /* Reversed or unmounted. */ });
      return animation;
    };
    let height = resize(from.height, target, duration);
    const observer = new ResizeObserver(() => {
      const next = measure();
      if (next === target) return;
      target = next;
      const visible = element.getBoundingClientRect().height;
      height.cancel();
      height = resize(visible, target, Math.max(0, deadline - performance.now()));
    });
    if (present) observer.observe(content);
    return () => {
      active = false;
      observer.disconnect();
      if (!open.current) interrupted.current = {
        height: element.getBoundingClientRect().height,
        opacity: Number(getComputedStyle(element).opacity),
      };
      height.cancel();
      fade.cancel();
    };
  }, [present, reducedMotion]);

  return (
    <motion.div
      ref={node}
      className="min-w-0 overflow-hidden"
      data-sidebar-disclosure-body=""
      inert={!present}
      aria-hidden={!present || undefined}
    >
      <div className={className}>{children}</div>
    </motion.div>
  );
}

/** Animate the whole list in normal flow; retain departing rows only for exit. */
export function SidebarGroupContent({
  expanded,
  children,
  className,
  fitViewport = false,
}: {
  expanded: boolean;
  children: ReactNode;
  className?: string;
  fitViewport?: boolean;
}) {
  const initiallyOpen = useRef(expanded);
  useLayoutEffect(() => { initiallyOpen.current = false; }, []);
  return (
    <AnimatePresence initial={false}>
      {expanded && (fitViewport ? (
        <ViewportGroupBody key="content" className={className} initiallyOpen={initiallyOpen.current}>
          {children}
        </ViewportGroupBody>
      ) : (
        <GroupBody key="content" className={className}>
          {children}
        </GroupBody>
      ))}
    </AnimatePresence>
  );
}
