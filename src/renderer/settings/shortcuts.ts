export const settingsShortcuts = [
  { id: "newChat", key: "n", shift: false, display: "N" },
  { id: "newTask", key: "n", shift: true, display: "⇧+N" },
  { id: "search", key: "k", shift: false, display: "K" },
  { id: "doctor", key: "d", shift: true, display: "⇧+D" },
  { id: "switchMode", key: "w", shift: true, display: "⇧+W" },
  { id: "send", key: "Enter", shift: false, display: "↵", composer: true },
  { id: "newline", key: "Enter", shift: true, display: "⇧+↵", composer: true },
  { id: "stop", key: ".", shift: false, display: "." },
  { id: "approve", key: "Enter", shift: false, display: "↵" },
  { id: "deny", key: "Backspace", shift: false, display: "⌫" },
  { id: "openSettings", key: ",", shift: false, display: "," },
  { id: "restartOnboarding", key: "h", shift: true, display: "⇧+H" },
  { id: "back", key: "[", shift: false, display: "[" },
] as const;
export type AppShortcut = Exclude<
  (typeof settingsShortcuts)[number]["id"],
  "send" | "newline"
>;
export function matchAppShortcut(event: {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat?: boolean;
  isComposing?: boolean;
}): AppShortcut | null {
  if (
    !(event.metaKey || event.ctrlKey) ||
    event.altKey ||
    event.repeat ||
    event.isComposing
  )
    return null;
  const shortcut = settingsShortcuts.find(
    (item) =>
      !("composer" in item) &&
      item.key.toLowerCase() === event.key.toLowerCase() &&
      item.shift === event.shiftKey,
  );
  return (shortcut?.id as AppShortcut) ?? null;
}
