import { shell, systemPreferences } from "electron";
import { requestScreenPermission } from "./cua-permission-requests";

let opened = false;

/** Run in the actual Electron application, never a shell or Bun helper identity. */
export async function requestBosagentScreenPermission(): Promise<void> {
  if (process.platform !== "darwin") throw new Error("当前系统不需要 macOS 录屏权限。");
  await requestScreenPermission({
    granted: () => systemPreferences.getMediaAccessStatus("screen") === "granted",
    request: async () => {
      const { open, load, DataType } = await import("ffi-rs");
      const library = "bosagent-screen-permission";
      if (!opened) {
        open({ library, path: "/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics" });
        opened = true;
      }
      // The native call may wait on macOS. Keep Electron's main event loop
      // responsive while retaining this application's TCC process identity.
      await load({ library, funcName: "CGRequestScreenCaptureAccess", retType: DataType.Boolean,
        paramsType: [], paramsValue: [], runInNewThread: true });
    },
    openSettings: () => shell.openExternal("x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_ScreenCapture"),
  });
}
