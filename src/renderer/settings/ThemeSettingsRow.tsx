import { useId, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import type { ThemePreference } from "../../shared/workspace";
import selectedMark from "../assets/theme/selected.svg";
import { SettingsRow } from "./components/SettingsPrimitives";

const colorSchemeQuery = "(prefers-color-scheme: dark)";
function subscribeColorScheme(onChange: () => void) {
  const media = window.matchMedia(colorSchemeQuery);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}
function resolvedColorScheme() {
  return window.matchMedia(colorSchemeQuery).matches ? "dark" : "light";
}

function WorkspacePreview({ scheme }: { scheme: "light" | "dark" }) {
  return (
    <span className="settings-theme-workspace" data-scheme={scheme}>
      <span className="settings-theme-navigation" />
      <span className="settings-theme-content">
        <span className="settings-theme-short-line" />
        <span className="settings-theme-long-line" />
        <span className="settings-theme-composer" />
      </span>
    </span>
  );
}

export function ThemeSettingsRow({
  value,
  disabled,
  onChange,
}: {
  value: ThemePreference;
  disabled: boolean;
  onChange: (theme: ThemePreference) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const scheme = useSyncExternalStore(
    subscribeColorScheme,
    resolvedColorScheme,
    () => "light",
  );
  const text = (key: string) => t(`settingsSurface.${key}`);
  const description =
    value === "system"
      ? t("settingsSurface.themeSystemStatus", { theme: text(scheme) })
      : text(value);

  return (
    <SettingsRow id={id} label={text("theme")} description={description}>
      <div
        role="radiogroup"
        aria-labelledby={id}
        aria-describedby={`${id}-description`}
        aria-disabled={disabled}
        className="settings-theme-options"
        data-testid="settings-theme"
      >
        {(["system", "light", "dark"] as const).map((theme) => (
          <label key={theme} className="settings-theme-option">
            <input
              type="radio"
              name={id}
              value={theme}
              checked={value === theme}
              aria-disabled={disabled}
              onClick={(event) => {
                if (disabled) event.preventDefault();
              }}
              onKeyDown={(event) => {
                if (
                  disabled &&
                  [
                    " ",
                    "ArrowLeft",
                    "ArrowRight",
                    "ArrowUp",
                    "ArrowDown",
                  ].includes(event.key)
                ) {
                  event.preventDefault();
                }
              }}
              onChange={() => {
                if (!disabled) onChange(theme);
              }}
              data-testid={`settings-theme-${theme}`}
            />
            <span className="settings-theme-preview" aria-hidden="true">
              {theme !== "dark" && <WorkspacePreview scheme="light" />}
              {theme !== "light" && <WorkspacePreview scheme="dark" />}
            </span>
            <span className="settings-theme-label">
              {text(theme === "system" ? "themeSystem" : theme)}
              {value === theme && <img src={selectedMark} alt="" />}
            </span>
          </label>
        ))}
      </div>
    </SettingsRow>
  );
}
