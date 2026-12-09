import type { BrowserWindow } from "electron";
import type { OnboardingState } from "../shared/workspace.js";

type RendererWindow = Pick<
  BrowserWindow,
  "loadURL" | "loadFile" | "isDestroyed"
>;

/** Load the renderer at its persisted destination or the compact startup splash. */
export async function loadRendererEntry(
  window: RendererWindow,
  options: {
    rendererUrl?: string;
    rendererFile: string;
    debugTraceWindow?: boolean;
    recovery?: boolean;
    readOnboarding(): Promise<OnboardingState>;
  },
): Promise<void> {
  const onboarding = options.debugTraceWindow || options.recovery
    ? null
    : await options.readOnboarding().catch(() => null);
  if (window.isDestroyed()) return;
  const path = options.debugTraceWindow ? "/debug-trace"
    : options.recovery ? "/startup-recovery"
    : !onboarding || onboarding.completed ? "/startup"
    : onboarding.step === "welcome" ? "/onboarding/welcome"
    : "/onboarding/ai";
  if (options.rendererUrl) {
    const url = new URL(options.rendererUrl);
    if (!onboarding?.completed || !url.hash) url.hash = path;
    await window.loadURL(url.href);
  } else {
    await window.loadFile(options.rendererFile, { hash: path });
  }
}
