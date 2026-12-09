import { useTranslation } from "react-i18next";
import { ArrowDownToLine } from "lucide-react";
import type { SkillCatalogItemView, SkillEntryView } from "../../shared/skills";
import { skillIcon, skillIconType } from "./skill-icons";

/** Rows share the page's authoritative query data; actions remain explicit commands. */
export function SkillCards({
  entries,
  installedItem,
  locked,
  categoryLabel,
  onDetail,
  onToggle,
  onRemove,
  onInstall,
}: {
  entries: readonly SkillCatalogItemView[];
  installedItem(item: SkillCatalogItemView): SkillEntryView | undefined;
  locked: boolean;
  categoryLabel(category: string): string;
  onDetail(id: string): void;
  onToggle(id: string): void;
  onRemove(id: string): void;
  onInstall(item: SkillCatalogItemView): void;
}) {
  const { t, i18n } = useTranslation();
  return (
    <div className="skills-card-grid">
      {entries.map((item, index) => {
        const icon = skillIconType(item.category);
        const Icon = skillIcon(item.category);
        const saved = installedItem(item);
        const isInstalled = Boolean(saved);
        const isEnabled = saved?.enabled ?? false;
        return (
          <article
            key={item.id}
            className={
              "skills-card" + (isInstalled && !isEnabled ? " is-disabled" : "")
            }
            style={{ animationDelay: `${Math.min(index * 35, 210)}ms` }}
            onClick={(event) => {
              if (!(event.target as HTMLElement).closest("button"))
                onDetail(item.id);
            }}
            data-testid="skill-card"
          >
            <div className={`skills-card-icon skills-icon-${icon}`}>
              <Icon size={19} />
            </div>
            <div className="skills-card-main">
              <div className="skills-card-title-row">
                <h4>
                  <button
                    type="button"
                    className="skills-card-open"
                    onClick={() => onDetail(item.id)}
                  >
                    {item.name}
                  </button>
                </h4>
                {isInstalled && (
                  <span
                    className={`skills-installed-pill ${isEnabled ? "is-on" : ""}`}
                  >
                    <i />
                    {t(
                      isEnabled
                        ? "skills.status.enabled"
                        : "skills.status.disabled",
                    )}
                  </span>
                )}
              </div>
              <p className="skills-card-description">{item.description}</p>
              {saved && saved.availability !== "ready" && (
                <p role="alert">{t("skills.unavailable")}</p>
              )}
              <div className="skills-card-meta">
                <span className="skills-category-pill">
                  {categoryLabel(item.category)}
                </span>
                <span>{item.source}</span>
              </div>
            </div>
            <div className="skills-card-side">
              <span className="skills-card-stat">
                {saved
                  ? t(
                      saved.scope === "global"
                        ? "skills.scopeGlobal"
                        : "skills.scopeProject",
                    )
                  : "SkillHub"}
              </span>
              <span className="skills-card-stat">
                {new Date(item.updatedAt).toLocaleDateString(i18n.language)}
              </span>
              {isInstalled ? (
                <div className="skills-installed-actions">
                  <button
                    type="button"
                    className="skills-toggle-button"
                    role="switch"
                    aria-checked={isEnabled}
                    aria-label={t("skills.toggle", { name: item.name })}
                    onClick={() => onToggle(saved!.id)}
                    disabled={locked}
                  >
                    <i />
                  </button>
                  <button
                    type="button"
                    className="skills-remove-button"
                    onClick={() => onRemove(saved!.id)}
                    disabled={locked}
                  >
                    {t("skills.remove")}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="skills-install-button"
                  onClick={() => onInstall(item)}
                  disabled={locked}
                  data-testid={`skill-install-${item.id}`}
                >
                  <ArrowDownToLine size={14} />
                  {t("skills.install")}
                </button>
              )}
            </div>
          </article>
        );
      })}
    </div>
  );
}
