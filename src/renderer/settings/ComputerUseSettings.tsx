import { Button } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { DesktopController } from "../useDesktop";
import type { CuaInstallation } from "../../shared/cua-computer";
import { SettingsRow } from "./components/SettingsPrimitives";
import { CuaPermissionSettings } from "./CuaPermissionSettings";
import { useCuaConfigurationAccess } from "./useCuaConfigurationAccess";

const PLATFORM_KEY: Record<string, string> = {
  macos: "macOS",
  windows: "Windows",
  linux: "Linux",
  unsupported: "—",
};

/**
 * The platform name the configuration Work is told to verify. It comes from
 * Main's own detection so a Windows or Linux host never receives a macOS
 * instruction, and an unknown host falls back to a neutral label instead of a
 * guessed one.
 */
export function cuaPlatformLabel(
  installation: CuaInstallation | undefined,
): string {
  if (!installation) return PLATFORM_KEY.unsupported;
  return PLATFORM_KEY[installation.platform] ?? PLATFORM_KEY.unsupported;
}

/** Read-only installation facts. Never installs, prompts or takes the desktop. */
export function cuaInstallationQueryOptions(
  computerUse: DesktopController["computerUse"],
) {
  return {
    queryKey: ["settings", "cua-installation"] as const,
    queryFn: async ({
      signal,
    }: {
      signal: AbortSignal;
    }): Promise<CuaInstallation> => {
      const result = await computerUse({ action: "cuaInstallation" });
      signal.throwIfAborted();
      if (result.kind !== "cuaInstallation")
        throw new Error("installation unavailable");
      return result.installation;
    },
    networkMode: "always" as const,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
  };
}

function statusLabel(
  installation: CuaInstallation | undefined,
  text: (key: string, options?: Record<string, unknown>) => string,
): string {
  if (!installation) return text("cuaStatusChecking");
  switch (installation.status) {
    case "installed":
      return installation.version
        ? text("cuaStatusInstalled", { version: installation.version })
        : text("cuaStatusInstalledUnknownVersion");
    case "needs_attention":
      return text("cuaStatusNeedsAttention");
    case "unsupported":
      return text("cuaStatusUnsupported");
    default:
      return text("cuaStatusNotInstalled");
  }
}

/** Main owns installation facts; this surface passively refreshes them on return. */
export function ComputerUseInstallationRows({
  desktop,
  onConfigure,
}: {
  desktop: DesktopController;
  onConfigure: (platform: string, checkUpdates: boolean) => void;
}) {
  const { t } = useTranslation();
  const text = (key: string, options?: Record<string, unknown>) =>
    t(`computerUse.${key}`, options) as string;
  const query = useQuery(cuaInstallationQueryOptions(desktop.computerUse));
  const access = useCuaConfigurationAccess({ refresh: () => query.refetch({ cancelRefetch: false }) });
  const installation = query.data;
  const status = installation?.status;
  const installed = status === "installed";
  const platform = cuaPlatformLabel(installation);
  const macos = installation?.platform === "macos";
  const grants = macos ? installation?.systemPermissions : null;
  const missing = grants
    ? [
        grants.accessibility === false
          ? text("cuaPermissionAccessibility")
          : null,
        grants.screenRecording === false
          ? text("cuaPermissionScreenRecording")
          : null,
      ].filter((item): item is string => !!item)
    : [];
  const permissionWarning =
    installed && macos
      ? missing.length
        ? text("cuaPermissionsMissing", { missing: missing.join("、") })
        : grants?.accessibility === true && grants.screenRecording === true
          ? null
          : text("cuaPermissionsUnknown")
      : null;
  const hintKey =
    installation?.session?.interactive === false
      ? "cuaHeadlessHint"
      : installation?.session?.display === "wayland"
        ? "cuaWaylandHint"
        : installed
          ? "detectedHint"
          : status === "needs_attention"
            ? "cuaNeedsAttentionHint"
            : status === "unsupported"
              ? "cuaUnsupportedHint"
              : "cuaCheckingHint";
  const showStatus = status !== "not_installed";
  const refresh = (
    <Button
      variant="ghost"
      isIconOnly
      className="cua-refresh-button"
      aria-label={text("cuaRefresh")}
      data-testid="cua-installation-refresh"
      isDisabled={query.isFetching}
      onPress={() => void access.refresh()}
    >
      <img
        src="./assets/settings-v2/cua-refresh.svg"
        width="16"
        height="16"
        alt=""
      />
    </Button>
  );
  return (
    <>
      {showStatus && (
        <div className="settings-row">
          <div className="settings-row-copy">
            <div className="settings-row-label">
              {text("cuaInstallLabel", { platform })}
            </div>
            <p>
              {query.isError ? text("installationReadFailed") : text(hintKey)}
            </p>
            {installation?.version && (
              <p className="cua-installation-detail">
                cua-driver {installation.version}
              </p>
            )}
            {installation?.driverPath && (
              <p className="cua-installation-detail">
                {installation.driverPath}
              </p>
            )}
          </div>
          <div className="settings-row-control cua-status-actions">
            <span
              className="cua-status"
              data-status={
                query.isError ? "needs_attention" : (status ?? "checking")
              }
              data-testid="cua-installation-status"
            >
              {query.isError
                ? text("cuaStatusNeedsAttention")
                : installed
                  ? text("cuaStatusInstalledUnknownVersion")
                  : statusLabel(installation, text)}
            </span>
            {refresh}
          </div>
        </div>
      )}
      {query.isError && (
        <p role="alert" className="cua-read-error">
          {text("installationReadFailed")}
        </p>
      )}
      <CuaPermissionSettings desktop={desktop} installation={installation}
        refresh={access.refresh} readFailed={query.isError} />
      <SettingsRow
        label={text(installed ? "checkConfiguration" : "configureTitle")}
        description={text(
          macos
            ? installed
              ? "installedPermissionHint"
              : "configureHint"
            : "configureOtherHint",
        )}
      >
        <div className="cua-status-actions">
          <Button
            className="cua-configure-button"
            size="sm"
            data-testid="cua-agent-config"
            isDisabled={
              query.isError ||
              !installation ||
              status === "unsupported" ||
              installation.session?.interactive === false
            }
            onPress={() => onConfigure(platform, installed)}
          >
            <img
              src="./assets/settings-v2/cua-configure.svg"
              width="16"
              height="16"
              alt=""
            />
            {text(installed ? "checkWithAgent" : "configureWithAgent")}
          </Button>
        </div>
      </SettingsRow>
      {permissionWarning && (
        <p
          className="cua-permission-note"
          data-status={missing.length ? "needs_attention" : "checking"}
        >
          {permissionWarning}
        </p>
      )}
    </>
  );
}

export { cuaConfigurationPrompt } from "./cua-prompt";
