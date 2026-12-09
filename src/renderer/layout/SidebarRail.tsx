import "./SidebarRail.css";
import { useUiReducedMotion } from "../ui/motion";
import { Fragment, useEffect, type ReactNode, type PropsWithChildren } from "react";
import { isWindows } from "../platform";
import { AnimatePresence, motion } from "motion/react";

// Windows mounts and unmounts the rail synchronously, matching the native layout.
const SidebarPresence = isWindows
  ? Fragment
  : function AnimatedSidebarPresence({ children }: PropsWithChildren) {
      return <AnimatePresence initial={false}>{children}</AnimatePresence>;
    };

/** One rail transition for workspace and settings; content owns its commands. */
export function SidebarRail({
  open,
  width,
  resizing = false,
  children,
  onAnimationComplete,
}: {
  open: boolean;
  width: number;
  resizing?: boolean;
  children: ReactNode;
  onAnimationComplete?: () => void;
}) {
  const reduceMotion = useUiReducedMotion();
  useEffect(() => {
    if (isWindows) window.dispatchEvent(new Event("bosagent:workspace-layout-settled"));
  }, [open]);
  return (
    <SidebarPresence>
      {open && (
        <motion.div
          key="workspace-sidebar-rail"
          initial={isWindows ? false : { width: 0, opacity: 0 }}
          animate={{ width, opacity: 1 }}
          exit={{ width: 0, opacity: 0 }}
          transition={{
            duration: isWindows || reduceMotion || resizing ? 0 : 0.22,
            ease: [0.22, 1, 0.36, 1],
          }}
          onAnimationComplete={onAnimationComplete}
          className="workspace-sidebar-rail flex shrink-0 overflow-hidden"
          aria-hidden={!open}
          inert={!open}
        >
          {children}
        </motion.div>
      )}
    </SidebarPresence>
  );
}
