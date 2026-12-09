import { useTranslation } from "react-i18next";
import { SettingsRow, SettingsSection } from "./components/SettingsPrimitives";
import { settingsShortcuts } from "./shortcuts";

const shortcutGroups = [
  {
    titleKey: "shortcutNav",
    ids: ["newChat", "newTask", "search", "switchMode", "doctor", "openSettings", "back"],
  },
  {
    titleKey: "shortcutComposer",
    ids: ["send", "newline"],
  },
  {
    titleKey: "shortcutExecution",
    ids: ["stop", "approve", "deny"],
  },
] as const;

export function ShortcutsSettingsPage() {
  const { t } = useTranslation();
  const modifier =
    typeof navigator !== "undefined" && !/Mac/.test(navigator.platform)
      ? "Ctrl"
      : "⌘";
  return (
    <div data-testid="settings-shortcuts-page">
      {shortcutGroups.map((group) => (
        <SettingsSection
          key={group.titleKey}
          title={t(`settingsSurface.${group.titleKey}`)}
        >
          {group.ids.map((id) => {
            const shortcut = settingsShortcuts.find((item) => item.id === id)!;
            return (
              <SettingsRow
                key={shortcut.id}
                label={t(`settingsSurface.${shortcut.id}`)}
              >
                <kbd className="settings-keycap">
                  {"composer" in shortcut
                    ? shortcut.display
                    : `${modifier}+${shortcut.display}`}
                </kbd>
              </SettingsRow>
            );
          })}
        </SettingsSection>
      ))}
      <p className="settings-footnote">{t("settingsSurface.shortcutNote")}</p>
    </div>
  );
}
