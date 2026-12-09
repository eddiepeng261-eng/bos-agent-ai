import { useState, useSyncExternalStore } from "react";

const stationaryQuery = "(prefers-reduced-motion: reduce), (forced-colors: active)";
const subscribeMotion = (notify: () => void) => {
  const query = window.matchMedia(stationaryQuery);
  query.addEventListener("change", notify);
  return () => query.removeEventListener("change", notify);
};
const stationarySnapshot = () => window.matchMedia(stationaryQuery).matches;

/** Presentation history only. Interrupted updates replace, never queue. */
export function WorkRollingValue({ value, animate, direction = "up", digit = false, shimmer = false }: {
  value: string; animate: boolean; direction?: "up" | "down"; digit?: boolean; shimmer?: boolean;
}) {
  const stationary = useSyncExternalStore(subscribeMotion, stationarySnapshot, () => true);
  const enabled = animate && !stationary;
  const [frame, setFrame] = useState({ value, previous: null as string | null, revision: 0 });
  if (frame.value !== value) setFrame({ value, previous: enabled ? frame.value : null, revision: frame.revision + 1 });
  if (!enabled && frame.previous !== null) setFrame({ ...frame, previous: null });
  const moving = enabled && frame.previous !== null;
  // Keep the continuous ink effect separate from the bounded transform layer.
  const ink = (text: string) => shimmer ? <span className={enabled ? "work-current-action" : undefined}>{text}</span> : text;
  return <span className={`work-roll ${digit ? "work-roll-digit" : "work-roll-label"}`} data-direction={direction} data-moving={moving} aria-hidden="true">
    {moving && <span key={`out-${frame.revision}`} className="work-roll-out">{ink(frame.previous!)}</span>}
    <span key={`in-${frame.revision}`} className={moving ? "work-roll-in" : "work-roll-rest"}
      onAnimationEnd={event => { if (event.target === event.currentTarget) setFrame(current => current.revision === frame.revision ? { ...current, previous: null } : current); }}>{ink(value)}</span>
  </span>;
}
/** Place identity makes only changed digits roll; the sign stays stationary. */
export function WorkRollingCount({ value, animate }: { value: number; animate: boolean }) {
  const [last, setLast] = useState({ value, direction: "up" as "up" | "down" });
  if (last.value !== value) setLast({ value, direction: value < last.value ? "down" : "up" });
  const digits = String(value).split("");
  return <span className="work-rolling-count" aria-hidden="true">
    {digits.map((digit, index) => <WorkRollingValue key={digits.length - index} value={digit} digit animate={animate} direction={last.direction} />)}
  </span>;
}
