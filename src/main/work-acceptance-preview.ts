import type { BrowserWindow as Window } from "electron";
import { join } from "node:path";

type PreviewHost = Pick<
  typeof import("electron"),
  "app" | "BrowserWindow" | "Menu" | "MenuItem" | "session"
>;

/** Opt-in development window: fixture data never enters a production bridge. */
export async function installWorkAcceptancePreview(
  host: PreviewHost,
  enabled = process.env.BOSAGENT_WORK_ACCEPTANCE_PREVIEW === "1",
): Promise<void> {
  const { app, BrowserWindow, Menu, MenuItem, session } = host;
  if (app.isPackaged || !enabled) return;
  await app.whenReady();

  const previewSession = session.fromPartition("work-acceptance-preview");
  previewSession.setPermissionRequestHandler((_contents, _permission, reply) =>
    reply(false),
  );
  previewSession.setPermissionCheckHandler(() => false);
  previewSession.webRequest.onBeforeRequest(
    { urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"] },
    (_details, reply) => reply({ cancel: true }),
  );
  let window: Window | null = null;
  const open = async () => {
    if (window && !window.isDestroyed()) {
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
      return;
    }
    const owned = new BrowserWindow({
      title: "Work 场景预览 · UI 模拟",
      show: false,
      width: 1100,
      height: 900,
      webPreferences: {
        session: previewSession,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        webviewTag: false,
      },
    });
    window = owned;
    owned.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    owned.webContents.on("will-navigate", (event) => event.preventDefault());
    owned.once("closed", () => {
      if (window === owned) window = null;
    });
    try {
      await owned.loadFile(
        join(app.getAppPath(), "build/work-acceptance-preview/index.html"),
      );
      if (!owned.isDestroyed()) {
        owned.show();
        console.log("BOSAGENT_WORK_SCENES_READY ui_simulation=true");
      }
    } catch (error) {
      if (!owned.isDestroyed()) owned.destroy();
      throw error;
    }
  };
  const menu =
    Menu.getApplicationMenu() ??
    Menu.buildFromTemplate([
      { role: "appMenu" },
      { role: "editMenu" },
      { role: "viewMenu" },
      { role: "windowMenu" },
    ]);
  menu.append(
    new MenuItem({
      label: "开发验收",
      submenu: [
        {
          label: "Work 场景预览（UI 模拟）",
          click: () => {
            void open().catch(() =>
              console.error("BOSAGENT_WORK_SCENES_LOAD_FAILED"),
            );
          },
        },
      ],
    }),
  );
  Menu.setApplicationMenu(menu);
  app.once("before-quit", () => {
    if (window && !window.isDestroyed()) window.destroy();
    window = null;
  });
  await open();
}
