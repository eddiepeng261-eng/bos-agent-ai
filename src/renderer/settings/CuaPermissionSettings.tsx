import { useRef, useState } from "react";
import { Button } from "@heroui/react";
import { useStore } from "zustand";
import { useTranslation } from "react-i18next";
import type { CuaInstallation } from "../../shared/cua-computer";
import type { DesktopController } from "../useDesktop";
import { SettingsRow, SettingsSwitch } from "./components/SettingsPrimitives";

/** Main owns grants. Local state only prevents duplicate user gestures. */
export function CuaPermissionSettings({ desktop, installation, refresh, readFailed }: {
  desktop: DesktopController;
  installation: CuaInstallation | undefined;
  refresh(): Promise<unknown>;
  readFailed: boolean;
}) {
  const { t } = useTranslation();
  const enabled = useStore(desktop.computerUseStore, state => state.desktop.enabled);
  const [pending, setPending] = useState<string | null>(null);
  const busy = useRef(false);
  const refreshRef = useRef(refresh); refreshRef.current = refresh;
  const request = async (target: "driver" | "bosagent") => {
    if (busy.current) return;
    busy.current = true; setPending(target);
    try { await desktop.computerUse({ action: "requestCuaPermission", target }); }
    catch (error) { desktop.failure(error); }
    finally {
      try { await refreshRef.current(); }
      finally { busy.current = false; setPending(null); }
    }
  };
  const toggle = async (value: boolean) => {
    if (busy.current) return;
    busy.current = true; setPending("access");
    try { await desktop.computerUse({ action: "setDesktopEnabled", enabled: value }); }
    catch (error) { desktop.failure(error); }
    finally { busy.current = false; setPending(null); }
  };
  const state = (value: boolean | null | undefined) => t(`computerUse.systemPermissionState.${
    readFailed || value == null ? "unknown" : value ? "granted" : "not_granted"}`);
  const driver = installation?.systemPermissions;
  return <>
    <SettingsRow label={t("computerUse.desktopEnabled")} description={t(`computerUse.${
      installation?.platform === "windows" ? "desktopWindowsHint" : installation?.platform === "linux" ? "desktopLinuxHint" : "desktopEnabledHint"}`)}>
      <SettingsSwitch label={t("computerUse.desktopEnabled")} checked={enabled}
        disabled={!!pending || !installation || installation.platform === "unsupported"}
        onChange={value => void toggle(value)} testId="settings-computer-enabled" />
    </SettingsRow>
    {installation?.platform === "macos" && <>
      <SettingsRow label={t("computerUse.driverPermissionsTitle")}
        description={`${t("computerUse.permission.accessibility")}: ${state(driver?.accessibility)} · ${t("computerUse.permission.screenCapture")}: ${state(driver?.screenRecording)}`}>
        {!readFailed && driver?.accessibility === true && driver.screenRecording === true
          ? <span>{state(true)}</span>
          : <Button size="sm" variant="secondary" data-testid="cua-permission-driver"
            isDisabled={!!pending || installation.status !== "installed" || readFailed}
            onPress={() => void request("driver")}>{t(pending === "driver" ? "computerUse.permissionChecking" : "computerUse.requestPermission")}</Button>}
      </SettingsRow>
      <SettingsRow label={t("computerUse.bosagentScreenPermissionTitle")}
        description={`${t("computerUse.bosagentScreenPermissionHint")} ${state(installation.bosagentScreenRecording)}`}>
        {!readFailed && installation.bosagentScreenRecording === true
          ? <span>{state(true)}</span>
          : <Button size="sm" variant="secondary" data-testid="cua-permission-bosagent" isDisabled={!!pending || readFailed}
            onPress={() => void request("bosagent")}>{t(pending === "bosagent" ? "computerUse.permissionChecking" : "computerUse.requestPermission")}</Button>}
      </SettingsRow>
    </>}
  </>;
}
