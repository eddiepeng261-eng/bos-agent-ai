import { useTranslation } from "react-i18next";
import {
  SettingsPageHeader,
  SettingsRow,
} from "./components/SettingsPrimitives";
import "./AboutPage.css";

export function AboutPage({ appVersion }: { appVersion?: string }) {
  const { t } = useTranslation();
  return (
    <main
      className="about-page settings-page about-page-content"
      data-testid="settings-about-page"
    >
      <SettingsPageHeader
        title={t("settings.about.title")}
        description={t("settings.about.tagline")}
      />
      <div className="settings-group about-brand">
        <SettingsRow
          label="BosAgent"
          description={t("settings.about.appTagline")}
        >
          <span
            className="about-version"
            aria-label={t("settings.about.version")}
            data-testid="about-version"
          >
            {appVersion ? `v${appVersion}` : "—"}
          </span>
        </SettingsRow>
      </div>
      <footer>© {new Date().getFullYear()} BosAgent</footer>
    </main>
  );
}
