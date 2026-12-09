/**
 * Renderer-safe platform check (Web APIs only — the renderer must not
 * import Node or Electron runtime APIs). Used to reserve space for the
 * macOS traffic lights now that the title bar is hidden (titleBarStyle).
 */
export const isMac =
  typeof navigator !== "undefined" &&
  (/^Mac/.test(navigator.platform) || /Macintosh/.test(navigator.userAgent));

export const isWindows =
  typeof navigator !== "undefined" && /^Win/.test(navigator.platform);
