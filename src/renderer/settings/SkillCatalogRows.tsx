import { skillIcon } from "./skill-icons";
import { useTranslation } from "react-i18next";
import { LoaderCircle } from "lucide-react";
import type { SkillCatalogItemView, SkillEntryView } from "../../shared/skills";

export function SkillCatalogRows({
  entries,
  installingSlug,
  onCancelInstall,
  locked,
  installedItem,
  onToggle,
  onRemove,
  categoryLabel,
  onDetail,
  onInstall,
}: {
  entries: readonly SkillCatalogItemView[];
  installingSlug?: string;
  onCancelInstall?(): void;
  locked: boolean;
  installedItem(item: SkillCatalogItemView): SkillEntryView | undefined;
  onToggle(id: string): void;
  onRemove(id: string): void;
  categoryLabel(category: string): string;
  onDetail(id: string): void;
  onInstall(item: SkillCatalogItemView): void;
}) {
  const { t } = useTranslation();
  return (
    <div className="skill-catalog-rows">
      {entries.map((item) => {
        const saved = installedItem(item);
        const Icon = skillIcon(item.category);
        return (
          <article
            className="skill-catalog-row"
            key={item.id}
            onClick={(event) => {
              if (
                !(event.target as Element).closest(
                  "button, .skill-catalog-install-progress",
                )
              )
                onDetail(item.id);
            }}
            data-testid="skill-card"
          >
            <div className="skill-catalog-brand" aria-hidden="true">
              <Icon size={20} />
            </div>
            <div className="skill-catalog-copy">
              <button
                type="button"
                className="skill-catalog-title"
                onClick={() => onDetail(item.id)}
              >
                {item.name}
              </button>
              <p className="skill-catalog-description">{item.description}</p>
              {saved && saved.availability !== "ready" && (
                <p role="alert">{t("skills.unavailable")}</p>
              )}
              <p>
                SkillHub · {categoryLabel(item.category)} · {item.source}
              </p>
            </div>
            {installingSlug === item.id ? (
              <div className="skill-catalog-install-progress">
                <span role="status">
                  <LoaderCircle
                    size={14}
                    className="motion-safe:animate-spin"
                    aria-hidden="true"
                  />
                  {t("skills.installing")}
                </span>
                {onCancelInstall && (
                  <button
                    type="button"
                    className="skills-remove-button"
                    onClick={onCancelInstall}
                  >
                    {t("skills.cancel")}
                  </button>
                )}
              </div>
            ) : saved ? (
              <div className="skills-installed-actions">
                <button
                  type="button"
                  className="skills-toggle-button"
                  role="switch"
                  aria-checked={saved.enabled}
                  aria-label={t("skills.toggle", { name: item.name })}
                  onClick={() => onToggle(saved.id)}
                  disabled={locked}
                >
                  <i />
                </button>
                <button
                  type="button"
                  className="skills-remove-button"
                  onClick={() => onRemove(saved.id)}
                  disabled={locked}
                >
                  {t("skills.remove")}
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="skill-catalog-install"
                onClick={() => onInstall(item)}
                disabled={locked}
                data-testid={`skill-install-${item.id}`}
              >
                {t("skills.install")}
              </button>
            )}
          </article>
        );
      })}
    </div>
  );
}
