import { motion, useIsPresent } from "motion/react";
import { useState, useSyncExternalStore, type ReactNode } from "react";

const motionPreference = "(prefers-reduced-motion: reduce)";
const readMotionPreference = () =>
  typeof window !== "undefined" && window.matchMedia(motionPreference).matches;
const subscribeMotionPreference = (notify: () => void) => {
  const query = window.matchMedia(motionPreference);
  query.addEventListener("change", notify);
  return () => query.removeEventListener("change", notify);
};

export function useStartupReducedMotion() {
  return useSyncExternalStore(
    subscribeMotionPreference,
    readMotionPreference,
    () => false,
  );
}

/** Keep departing pages visible for Motion's exit, but never interactive. */
export function StartupStage({
  stage,
  children,
  animate = true,
  direction = "forward",
}: {
  stage: string;
  children: ReactNode;
  animate?: boolean;
  direction?: "forward" | "back";
}) {
  const present = useIsPresent();
  const reduced = useStartupReducedMotion();
  const [entered, setEntered] = useState(false);
  const isForward = direction === "forward";
  return (
    <motion.div
      className="h-screen w-full min-w-0 shrink-0 overflow-hidden"
      data-startup-stage={stage}
      data-exiting={!present}
      data-entered={entered && present}
      data-reduced={reduced}
      inert={!present}
      aria-hidden={!present || undefined}
      custom={direction}
      variants={{
        initial: {
          opacity: animate ? 0 : 1,
          x: !animate || reduced ? 0 : isForward ? 24 : -24,
          scale: !animate || reduced ? 1 : 0.995,
        },
        enter: {
          opacity: 1,
          x: 0,
          scale: 1,
          transition: {
            duration: !animate ? 0 : reduced ? 0.1 : 0.28,
            ease: [0.16, 1, 0.3, 1],
          },
        },
        exit: {
          opacity: animate ? 0 : 1,
          x: !animate || reduced ? 0 : isForward ? -20 : 20,
          scale: !animate || reduced ? 1 : 0.995,
          transition: {
            duration: !animate ? 0 : reduced ? 0.1 : 0.22,
            ease: [0.4, 0, 1, 1],
          },
        },
      }}
      initial="initial"
      animate="enter"
      exit="exit"
      onAnimationComplete={(definition) => {
        if (definition === "enter") setEntered(true);
      }}
    >
      {children}
    </motion.div>
  );
}
