import type { DesktopBridge } from "../shared/protocol";

export function desktopApi(): DesktopBridge {
  const api = window.bosagent;
  if (typeof api?.auth !== "function") {
    // Keep this bridge lookup free of the renderer's React/i18n module graph.
    // The lookup is also used by hook-level tests before LocaleGate mounts.
    throw new Error("Desktop bridge is unavailable");
  }
  return api;
}
