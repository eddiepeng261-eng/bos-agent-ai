import { useSyncExternalStore, type CSSProperties } from "react";

/** Shared UI timing: controls track intent; surfaces explain a change of context. */
export const uiMotion = {
  control: 0.18,
  enter: 0.22,
  exit: 0.14,
  ease: [0.2, 0.8, 0.2, 1] as const,
};
export const uiMotionStyle = {
  "--ui-motion-control": `${uiMotion.control}s`,
  "--ui-motion-enter": `${uiMotion.enter}s`,
  "--ui-motion-ease": `cubic-bezier(${uiMotion.ease.join(",")})`,
} as CSSProperties;

const preference = "(prefers-reduced-motion: reduce)";
const read = () => window.matchMedia(preference).matches;
const subscribe = (notify: () => void) => {
  const query = window.matchMedia(preference);
  query.addEventListener("change", notify);
  return () => query.removeEventListener("change", notify);
};
export function useUiReducedMotion() {
  return useSyncExternalStore(subscribe, read, () => true);
}
