import { app, dialog } from "electron";
import { DesktopProfileError } from "./desktop-data-profile.js";
import { configureDesktopDataProfile } from "./desktop-startup-profile.js";
import { acquireSingleInstanceLock } from "./desktop-single-instance.js";
import { registerOfficePreviewProtocol } from "./office-preview-protocol.js";

function openDesktopProfile(): boolean | undefined {
  try {
    const initialize = configureDesktopDataProfile();
    if (!acquireSingleInstanceLock()) return false;
    initialize();
    return true;
  } catch (error) {
    const code = error instanceof DesktopProfileError ? error.code : "unknown";
    console.error(`BOSAGENT_DESKTOP_PROFILE_FAILED ${code}`);
    dialog.showErrorBox(
      app.getName() || "BosAgent",
      "无法打开此版本的数据目录。请检查目录权限和版本标记。\nCould not open this edition’s data directory. Check its permissions and edition marker.",
    );
    app.exit(1);
    return undefined;
  }
}

const opened = openDesktopProfile();
if (opened) {
  registerOfficePreviewProtocol();
  await import("./index.js");
  if (!app.isPackaged && process.env.BOSAGENT_WORK_ACCEPTANCE_PREVIEW === "1") {
    const { installWorkAcceptancePreview } = await import(
      "./work-acceptance-preview.js"
    );
    void installWorkAcceptancePreview(await import("electron")).catch(() => {
      console.error("BOSAGENT_WORK_SCENES_LOAD_FAILED");
    });
  }
} else if (opened === false) {
  app.exit(0);
}
