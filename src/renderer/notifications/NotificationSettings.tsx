import { useState } from "react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { useTranslation } from "react-i18next";
import type { DesktopController } from "../useDesktop";
import type { SettingsController } from "../settings/useSettingsController";
import {
  SettingsRow,
  SettingsSection,
  SettingsStatus,
  SettingsSwitch,
} from "../settings/components/SettingsPrimitives";
import "./NotificationSettings.css";

export function NotificationSettings({
  desktop,
  controller,
}: {
  desktop: DesktopController;
  controller: SettingsController;
}) {
  const { t } = useTranslation();
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState("");
  const snapshot = useStore(
    desktop.notificationStore,
    useShallow((state) => ({
      preferences: state.preferences,
      support: state.support,
      lastError: state.lastError,
    })),
  );
  async function perform(action: () => Promise<unknown>) {
    if (pending) return;
    setPending(true);
    setStatus("");
    try {
      await action();
    } catch {
      setStatus(t("notifications.saveFailed"));
    } finally {
      setPending(false);
    }
  }
  const text = (key: string) => t(`settingsSurface.${key}`);
  return (
    <div
      id="notification-settings"
      tabIndex={-1}
      data-testid="notification-settings"
      className="notification-settings"
    >
      <SettingsSection title={text("systemNotifications")}>
        {(["enabled", "preview", "details", "sound"] as const).map((key) => (
          <SettingsRow
            key={key}
            label={text(`notification_${key}`)}
            description={text(`notification_${key}_description`)}
          >
            <input
              type="checkbox"
              className="settings-checkbox-switch"
              aria-label={text(`notification_${key}`)}
              data-testid={`notifications-${key}`}
              checked={snapshot.preferences[key]}
              disabled={
                pending ||
                snapshot.support === "unavailable" ||
                (key !== "enabled" && !snapshot.preferences.enabled)
              }
              onChange={(e) => {
                const checked = e.target.checked;
                void perform(async () => {
                  const result = await desktop.notificationAction({
                    action: "setPreferences",
                    preferences: {
                      ...desktop.notificationStore.getState().preferences,
                      [key]: checked,
                    },
                  });
                  if (result.operation?.status === "failed")
                    setStatus(t("notifications.saveFailed"));
                });
              }}
            />
          </SettingsRow>
        ))}
      </SettingsSection>
      <SettingsSection title={text("inAppFeedback")}>
        <SettingsRow
          label={text("interactionSounds")}
          description={text("interactionSoundsDescription")}
        >
          <SettingsSwitch
            label={text("interactionSounds")}
            checked={controller.preferences.interactionSounds}
            disabled={controller.disabled}
            testId="notifications-interaction-sounds"
            onChange={(interactionSounds) =>
              void controller.savePreferences({ interactionSounds })
            }
          />
        </SettingsRow>
        <SettingsRow
          label={text("testNotifications")}
          description={text("testNotificationsDescription")}
        >
          <button
            type="button"
            className="notification-test-button"
            data-testid="notifications-test"
            disabled={pending || snapshot.support === "unavailable"}
            onClick={() =>
              void perform(async () => {
                const result = await desktop.notificationAction({
                  action: "test",
                });
                setStatus(
                  t(`notifications.${result.operation?.status ?? "failed"}`),
                );
              })
            }
          >
            {text("sendTestNotification")}
          </button>
        </SettingsRow>
      </SettingsSection>
      {(status || snapshot.lastError || snapshot.support !== "supported") && (
        <p role="status" className="notification-status">
          {snapshot.lastError
            ? t(`notifications.${snapshot.lastError}`)
            : status || t(`notifications.${snapshot.support}`)}
        </p>
      )}
      <SettingsStatus
        pending={controller.pending}
        error={controller.error}
        pendingLabel={text("saving")}
      />
    </div>
  );
}
