import { useSyncExternalStore } from "react";

/**
 * A one-shot request from another page to open a task in the scheduler. Work
 * keeps no scheduler state of its own, so a receipt card asks the page to open
 * the task it just created instead of duplicating the dialogs.
 */
export type ScheduledFocus = {
  taskId: string;
  intent: "details" | "edit" | "duplicate";
};

let pending: ScheduledFocus | null = null;
const listeners = new Set<() => void>();

function publish() {
  for (const listener of listeners) listener();
}
export function requestScheduledFocus(focus: ScheduledFocus) {
  pending = focus;
  publish();
}
export function consumeScheduledFocus(focus: ScheduledFocus) {
  if (pending !== focus) return;
  pending = null;
  publish();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function useScheduledFocus(): ScheduledFocus | null {
  return useSyncExternalStore(
    subscribe,
    () => pending,
    () => null,
  );
}
