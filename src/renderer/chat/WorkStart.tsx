import { useTranslation } from "react-i18next";
import { WorkHomeActivity } from "./WorkHomeActivity";

/** Work home 29718:159293. The calendar reads local usage, never sample facts. */
export function WorkStart() {
  const { t } = useTranslation();
  return (
    <div className="work-start-content">
      <section className="work-start" aria-labelledby="work-start-title">
        <h1 id="work-start-title">{t("chat.heroTitle")}</h1>
        <p>{t("chat.heroSubtitle")}</p>
      </section>
      <WorkHomeActivity />
    </div>
  );
}
