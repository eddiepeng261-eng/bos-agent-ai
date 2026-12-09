import { nativeTheme, type BrowserWindow, type BrowserWindowConstructorOptions } from "electron";
import type { ThemePreference } from "../shared/workspace";

/** Match --background in the renderer's semantic palettes. */
export const WINDOW_BACKGROUNDS = {
  light: "#f5f5f5",
  dark: "#1c1c1c",
} as const;

const navigationWindows = new WeakSet<BrowserWindow>();

/** Only the main workspace exposes the native material behind its navigation. */
export function installNavigationMaterial(window: BrowserWindow): void {
  navigationWindows.add(window);
  paintWindow(window, nativeTheme.shouldUseDarkColors ? "dark" : "light");
}

const WINDOW_CONTROL_SYMBOLS = { light: "#0a0a0a", dark: "#fafafa" } as const;

export function mainWindowTitleBar(): BrowserWindowConstructorOptions {
  if (process.platform === "darwin") {
    return { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 20, y: 13 } };
  }
  return {
    titleBarStyle: "hidden",
    ...(process.platform === "win32" && {
      titleBarOverlay: {
        color: "#00000000",
        height: 40,
        symbolColor: WINDOW_CONTROL_SYMBOLS[nativeTheme.shouldUseDarkColors ? "dark" : "light"],
      },
    }),
  };
}

export function applyNativeTheme(theme: ThemePreference): "light" | "dark" {
  nativeTheme.themeSource = theme;
  return nativeTheme.shouldUseDarkColors ? "dark" : "light";
}

export function paintWindow(
  window: BrowserWindow,
  resolved: "light" | "dark",
  hasTitleBarOverlay = false,
): void {
  if (process.platform === "darwin" && navigationWindows.has(window)) {
    const transparent =
      !nativeTheme.prefersReducedTransparency &&
      !nativeTheme.shouldUseHighContrastColors;
    window.setVibrancy(transparent ? "sidebar" : null);
    window.setBackgroundColor(
      transparent ? "#00000000" : WINDOW_BACKGROUNDS[resolved],
    );
    return;
  }
  window.setBackgroundColor(WINDOW_BACKGROUNDS[resolved]);
  if (process.platform === "win32" && hasTitleBarOverlay) {
    window.setTitleBarOverlay({ symbolColor: WINDOW_CONTROL_SYMBOLS[resolved] });
  }
}
