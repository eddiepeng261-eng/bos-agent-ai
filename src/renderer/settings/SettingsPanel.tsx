import { useTranslation } from "react-i18next";
import { RefreshCw, Activity } from "lucide-react";
import { useDoctor } from "../doctor/context";
import { btn } from "../ui";
import type { DesktopHealth } from "../../shared/protocol";

export function SettingsPanel({
  health,
  loading,
  refresh,
  openDirectory,
  openLogDirectory,
}: {
  health?: DesktopHealth;
  loading: boolean;
  refresh: () => void;
  openDirectory: () => void;
  openLogDirectory: () => void;
}) {
  const { openDoctor } = useDoctor();
  const { t } = useTranslation();
  return (
    <div className="settings-management" data-testid="settings-panel">
      <section className="settings-panel-card">
          <div className="settings-toolbar">
            <h2 className="m-0 text-sm font-semibold text-foreground">
              {t("settings.panel.runtime")}
            </h2>
            <button
              className={`${btn} text-xs enabled:cursor-pointer disabled:cursor-not-allowed!`}
              onClick={refresh}
              disabled={loading}
            >
              <RefreshCw size={15} />
              {loading
                ? t("settings.panel.checking")
                : t("settings.panel.recheck")}
            </button>
          </div>
          <dl className="settings-runtime-facts">
            {(
              [
                [
                  t("settings.panel.desktopApp"),
                  health ? `BosAgent ${health.appVersion}` : "—",
                ],
                [
                  "Electron / Node",
                  health
                    ? `${health.electronVersion} / ${health.nodeVersion}`
                    : "—",
                ],
                [
                  t("settings.panel.worker"),
                  health
                    ? t("settings.panel.workerConnected", {
                        pid: health.workerPid,
                      })
                    : t("settings.panel.workerDisconnected"),
                ],
                [
                  t("settings.panel.workerStartedAt"),
                  health?.workerStartedAt
                    ? new Date(health.workerStartedAt).toLocaleString()
                    : "—",
                ],
                [
                  t("settings.panel.lastError"),
                  health?.lastError ?? t("settings.panel.none"),
                ],
              ] as const
            ).map(([label, value]) => (
              <div key={label} className="settings-runtime-row">
                <dt className="shrink-0 text-muted">{label}</dt>
                <dd className="m-0 text-right font-medium text-foreground">
                  {value}
                </dd>
              </div>
            ))}
            <div className="settings-runtime-row">
              <dt className="shrink-0 text-muted">
                {t("settings.panel.dataDirectory")}
              </dt>
              <dd className="m-0 rounded bg-default px-1.5 py-0.5 text-right font-mono text-xs wrap-anywhere text-foreground">
                {health?.dataDirectory ?? "—"}
              </dd>
            </div>
          </dl>
          <div className="mt-3 flex justify-end gap-2">
            <button className={`${(btn) || ""} enabled:cursor-pointer disabled:cursor-not-allowed!`} disabled={loading} onClick={openDirectory}>
              {t("settings.panel.openConfig")}
            </button>
            <button
              className={`${(btn) || ""} enabled:cursor-pointer disabled:cursor-not-allowed!`}
              disabled={loading}
              onClick={openLogDirectory}
            >
              {t("settings.panel.openLogs")}
            </button>
            <button
              className={`${btn} enabled:cursor-pointer gap-1.5`}
              disabled={loading}
              onClick={() => openDoctor()}
              data-testid="runtime-doctor-button"
            >
              <Activity size={14} />
              {t("doctor.title")}
            </button>
          </div>
        </section>
    </div>
  );
}
