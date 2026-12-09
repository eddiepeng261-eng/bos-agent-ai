import { desktopCapturer, session, systemPreferences, type BrowserWindow } from "electron";
import type { CuaStreamHost } from "./cua-preview-stream";
import { createCuaDisplayMediaHandler } from "./cua-stream-request";
import { requestBosagentScreenPermission } from "./macos-screen-permission";

/**
 * Electron-side adapter for the one-time preview grant. It is installed once
 * on the session of the trusted main window; no BrowserView/iframe request is
 * ever answered, audio is never granted, and the system picker is not used.
 *
 * The window list is enumerated with zero-size thumbnails and no icons: only
 * native window ids are read, titles are never used to choose a source.
 */
export function createCuaStreamHost(getMainWindow: () => BrowserWindow | null): CuaStreamHost {
  return {
    captureAllowed: () => !["denied", "restricted"].includes(systemPreferences.getMediaAccessStatus("screen")),
    screenPermission: () => process.platform === "darwin" ? systemPreferences.getMediaAccessStatus("screen") === "granted" : null,
    requestScreenPermission: requestBosagentScreenPermission,
    install(select) {
      if (typeof session.defaultSession.setDisplayMediaRequestHandler !== "function") return;
      session.defaultSession.setDisplayMediaRequestHandler(
        // Electron 44 typings omit the documented null denial value.
        createCuaDisplayMediaHandler({
          mainFrame: () => {
            const main = getMainWindow();
            return main && !main.isDestroyed() ? main.webContents.mainFrame : null;
          },
          sources: () => desktopCapturer.getSources({ types: ["window"], thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: false }),
          select: sources => select({ frameTrusted: true, audioRequested: false }, sources),
        }) as Parameters<typeof session.defaultSession.setDisplayMediaRequestHandler>[0],
        { useSystemPicker: false },
      );
    },
  };
}
