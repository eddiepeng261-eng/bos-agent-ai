import { isMac } from "../platform";
import { settingsShortcuts } from "./shortcuts";
import { useTranslation } from "react-i18next";
import type { Workspace } from "../../shared/workspace";
import type { LocalePreference } from "../../shared/locale";
import type { SettingsController } from "./useSettingsController";
import { ProxySettings } from "./ProxySettings";
import { ThemeSettingsRow } from "./ThemeSettingsRow";
import {
  SettingsRow,
  SettingsPageHeader,
  SettingsSection,
  SettingsSelect,
  SettingsStatus,
  SettingsSwitch,
} from "./components/SettingsPrimitives";

export function GeneralSettingsPage({
  workspace,
  controller: c,
}: {
  workspace: Pick<Workspace, "preferences" | "theme" | "locale" | "current">;
  controller: SettingsController;
}) {
  const { t } = useTranslation();
  const text = (key: string) => t(`settingsSurface.${key}`);
  return (
    <div data-testid="settings-general-page">
      <SettingsSection title={text("appearance")}>
        <SettingsRow
          label={text("language")}
          description={text("languageDescription")}
        >
          <SettingsSelect
            compact
            label={text("language")}
            value={workspace.locale}
            disabled={c.disabled}
            testId="settings-language"
            showIcons={false}
            options={[
              { id: "system", label: text("system") },
              { id: "zh-CN", label: "简体中文" },
              { id: "en-US", label: "English" },
              { id: "ja-JP", label: "日本語" },
            ]}
            onChange={(value) => void c.setLocale(value as LocalePreference)}
          />
        </SettingsRow>
        <ThemeSettingsRow
          value={workspace.theme}
          disabled={c.disabled}
          onChange={(value) => void c.setTheme(value)}
        />
      </SettingsSection>
      <SettingsSection title={text("startup")}>
        <SettingsRow
          label={text("restore")}
          description={text("restoreDescription")}
        >
          <SettingsSwitch
            label={text("restore")}
            checked={c.preferences.restoreSession}
            disabled={c.disabled}
            testId="settings-restore-session"
            onChange={(restoreSession) =>
              void c.savePreferences({ restoreSession })
            }
          />
        </SettingsRow>
      </SettingsSection>
      <SettingsPageHeader
        title={text("shortcuts")}
        description={text("shortcutsDescription")}
      />
      <SettingsSection title={text("keyboard")}>
        {(
          [
            "newChat",
            "newTask",
            "search",
            "switchMode",
            "stop",
            "approve",
            "deny",
          ] as const
        ).map((id) => {
          const shortcut = settingsShortcuts.find((item) => item.id === id)!;
          const modifier =
            typeof navigator !== "undefined" && !/Mac/.test(navigator.platform)
              ? "Ctrl"
              : "⌘";
          return (
            <SettingsRow key={id} label={text(id)}>
              <span className="settings-shortcut-keys">
                {[modifier, ...shortcut.display.split("+")].map(
                  (key, index) => (
                    <kbd key={index} className="settings-keycap">
                      {key}
                    </kbd>
                  ),
                )}
              </span>
            </SettingsRow>
          );
        })}
      </SettingsSection>
      <SettingsSection title={text("conversation")}>
        <SettingsRow
          label={text("showThinking")}
          description={text("showThinkingDescription")}
        >
          <SettingsSwitch
            label={text("showThinking")}
            checked={c.preferences.showThinking}
            disabled={c.disabled}
            testId="settings-show-thinking"
            onChange={(showThinking) =>
              void c.savePreferences({ showThinking })
            }
          />
        </SettingsRow>
      </SettingsSection>
      {isMac && (
        <SettingsSection title={text("otherSettings")}>
          <SettingsRow label={text("keepAwake")} description={text("keepAwakeDescription")}>
            <SettingsSwitch label={text("keepAwake")} checked={c.preferences.keepAwake}
              disabled={c.disabled} testId="settings-keep-awake"
              onChange={(keepAwake) => void c.savePreferences({ keepAwake })} />
            {c.keepAwakeStatus.status === "error" && (
              <button type="button" className="btn" disabled={c.disabled} onClick={() => void c.retryKeepAwake()}>
                {text("keepAwakeRetry")}
              </button>
            )}
          </SettingsRow>
          {c.keepAwakeStatus.status === "error" && <p className="settings-footnote" role="status">{text("keepAwakeError")}</p>}
        </SettingsSection>
      )}
      <ProxySettings controller={c} />
      {workspace.locale === "ja-JP" && (
        <p className="settings-footnote">{text("japaneseNote")}</p>
      )}
      <SettingsStatus
        pending={c.pending}
        error={c.error}
        pendingLabel={text("saving")}
      />
    </div>
  );
}
