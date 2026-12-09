import { useSyncExternalStore } from "react";

export const utcDayMs = 86_400_000;

export function utcBusinessDate(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

const listeners = new Set<() => void>();
let notifiedDay: string;
let timer: ReturnType<typeof setTimeout> | undefined;

function refresh() {
  const now = new Date();
  const day = utcBusinessDate(now);
  clearTimeout(timer);
  timer = setTimeout(refresh, utcDayMs - (now.getTime() % utcDayMs));
  if (notifiedDay === day) return;
  notifiedDay = day;
  listeners.forEach((listener) => listener());
}

export function subscribeUtcBusinessDate(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    notifiedDay = utcBusinessDate();
    window.addEventListener("focus", refresh);
    refresh();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      clearTimeout(timer);
      window.removeEventListener("focus", refresh);
    }
  };
}

export function useUtcBusinessDate() {
  return useSyncExternalStore(
    subscribeUtcBusinessDate,
    utcBusinessDate,
    utcBusinessDate,
  );
}
