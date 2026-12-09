import { useCallback, useRef, useState } from "react";

const prefix = "bosagent.sidebar.";

export function useSidebarDisclosure(mode: "work" | "chat") {
  const storageKey = prefix + mode;
  const [choices, setChoices] = useState<Record<string, boolean>>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
      return saved && typeof saved === "object" && !Array.isArray(saved)
        ? Object.fromEntries(Object.entries(saved).filter(([, value]) => typeof value === "boolean"))
        : {};
    } catch {
      return {};
    }
  });
  const expanded = (key: string, fallback = true) => choices[key] ?? fallback;
  const current = useRef(choices);
  const setExpanded = useCallback((key: string, open: boolean) => {
    if (current.current[key] === open) return;
    const next = { ...current.current, [key]: open };
    current.current = next;
    setChoices(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // Keep the current window usable if local storage is unavailable.
    }
  }, [storageKey]);
  return { expanded, setExpanded };
}
