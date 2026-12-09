import { useEffect, useState } from "react";
import { Modal } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { Check, Code2, Copy, Download, X, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { SkillCatalogItemView, SkillEntryView } from "../../shared/skills";
import { skillDocumentOptions } from "./skills-queries";
import "./SkillDetailDialog.css";

export function SkillDetailDialog({
  entry,
  saved,
  revision,
  Icon,
  category,
  locked,
  close,
  action,
}: {
  entry: SkillCatalogItemView;
  saved?: SkillEntryView;
  revision: string | null;
  Icon: LucideIcon;
  category: string;
  locked: boolean;
  close(): void;
  action(): void;
}) {
  const { t, i18n } = useTranslation();
  const [tab, setTab] = useState<"overview" | "markdown">("overview");
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">(
    "idle",
  );
  const documentQuery = useQuery(
    skillDocumentOptions(saved?.id ?? null, revision),
  );
  // Cards open this controlled modal without Modal.Trigger. Restore their focus
  // after the overlay has released its focus scope, unless another dialog opened.
  const [returnFocus] = useState(
    () => globalThis.document.activeElement as HTMLElement | null,
  );
  useEffect(
    () => () => {
      requestAnimationFrame(() => {
        if (
          returnFocus?.isConnected &&
          !globalThis.document.querySelector('[role="dialog"]')
        )
          returnFocus.focus();
      });
    },
    [returnFocus],
  );
  const markdown = documentQuery.data?.markdown;
  const showMarkdown = Boolean(markdown) && tab === "markdown";
  const updatedAt = new Date(entry.updatedAt);
  async function copyDocument() {
    if (!markdown) return;
    try {
      await navigator.clipboard.writeText(markdown);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  }
  return (
    <Modal.Root
      isOpen
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Modal.Backdrop isDismissable className="skills-detail-backdrop">
        <Modal.Container size="lg" className="skills-detail-container">
          <Modal.Dialog
            className="skills-detail-dialog"
            data-testid="skill-detail-dialog"
          >
            <Modal.Header className="skills-detail-header">
              <div className="skills-detail-brand">
                <Icon size={27} aria-hidden="true" />
              </div>
              <Modal.CloseTrigger
                className="skills-detail-close"
                aria-label={t("skills.closeDetails")}
              >
                <X size={23} aria-hidden="true" />
              </Modal.CloseTrigger>
              <Modal.Heading>{entry.name}</Modal.Heading>
              {entry.description && (
                <p className="skills-detail-description">{entry.description}</p>
              )}
              <p className="skills-detail-meta">
                {[entry.source, category].filter(Boolean).join(" · ")}
              </p>
            </Modal.Header>
            <Modal.Body className="skills-detail-body">
              {saved && documentQuery.isFetching && (
                <p role="status">{t("skills.loading")}</p>
              )}
              {documentQuery.isError && (
                <div role="alert" className="skills-detail-error">
                  <span>{t("skills.operationFailed")}</span>
                  <button
                    type="button"
                    onClick={() => void documentQuery.refetch()}
                  >
                    {t("skills.retry")}
                  </button>
                </div>
              )}
              {saved && saved.availability !== "ready" && (
                <p role="alert">{t("skills.unavailable")}</p>
              )}
              {markdown && (
                <div
                  className="skills-detail-tabs"
                  role="tablist"
                  aria-label={t("skills.details")}
                  onKeyDown={(event) => {
                    if (
                      !["ArrowLeft", "ArrowRight", "Home", "End"].includes(
                        event.key,
                      )
                    )
                      return;
                    event.preventDefault();
                    const next =
                      event.key === "Home"
                        ? "overview"
                        : event.key === "End"
                          ? "markdown"
                          : showMarkdown
                            ? "overview"
                            : "markdown";
                    setTab(next);
                    event.currentTarget
                      .querySelector<HTMLButtonElement>(`[data-tab="${next}"]`)
                      ?.focus();
                  }}
                >
                  {(["overview", "markdown"] as const).map((value) => (
                    <button
                      key={value}
                      type="button"
                      role="tab"
                      data-tab={value}
                      id={`skill-detail-tab-${value}`}
                      aria-controls="skill-detail-panel"
                      aria-selected={showMarkdown === (value === "markdown")}
                      tabIndex={
                        showMarkdown === (value === "markdown") ? 0 : -1
                      }
                      data-testid={
                        value === "markdown" ? "skill-markdown-tab" : undefined
                      }
                      onClick={() => setTab(value)}
                    >
                      {value === "markdown" ? "SKILL.md" : t("skills.overview")}
                    </button>
                  ))}
                </div>
              )}
              <div
                id="skill-detail-panel"
                role={markdown ? "tabpanel" : undefined}
                aria-labelledby={
                  markdown
                    ? `skill-detail-tab-${showMarkdown ? "markdown" : "overview"}`
                    : undefined
                }
              >
                {showMarkdown ? (
                  <div className="skills-markdown">
                    <div className="skills-markdown-toolbar">
                      <span>
                        <Code2 size={17} aria-hidden="true" /> markdown
                      </span>
                      <button
                        type="button"
                        aria-label={t("markdown.copyCode")}
                        onClick={() => void copyDocument()}
                      >
                        {copyState === "copied" ? (
                          <Check size={17} />
                        ) : (
                          <Copy size={17} />
                        )}
                      </button>
                      {copyState !== "idle" && (
                        <span role="status">
                          {t(
                            copyState === "copied"
                              ? "markdown.copied"
                              : "markdown.copyFailed",
                          )}
                        </span>
                      )}
                    </div>
                    <pre tabIndex={0}>{markdown}</pre>
                  </div>
                ) : (
                  <div className="skills-detail-overview">
                    {entry.included.length > 0 && (
                      <section className="skills-detail-included">
                        <h4>{t("skills.includes")}</h4>
                        <div>
                          {entry.included.map((name) => (
                            <span key={name}>{name}</span>
                          ))}
                        </div>
                      </section>
                    )}
                    <dl>
                      {entry.source && (
                        <div>
                          <dt>{t("skills.source")}</dt>
                          <dd>{entry.source}</dd>
                        </div>
                      )}
                      {saved && (
                        <div>
                          <dt>{t("skills.scopeLabel")}</dt>
                          <dd>
                            {t(
                              saved.scope === "global"
                                ? "skills.scopeGlobal"
                                : "skills.scopeProject",
                            )}
                          </dd>
                        </div>
                      )}
                      {!Number.isNaN(updatedAt.getTime()) && (
                        <div>
                          <dt>{t("skills.updated")}</dt>
                          <dd>{updatedAt.toLocaleDateString(i18n.language)}</dd>
                        </div>
                      )}
                    </dl>
                  </div>
                )}
              </div>
            </Modal.Body>
            <Modal.Footer className="skills-detail-footer">
              <span>
                {saved
                  ? t(
                      saved.scope === "global"
                        ? "skills.scopeGlobal"
                        : "skills.scopeProject",
                    )
                  : entry.source}
              </span>
              <button
                type="button"
                className="skills-detail-action"
                disabled={locked}
                onClick={action}
              >
                {saved ? <Check size={15} /> : <Download size={15} />}
                {saved
                  ? t(saved.enabled ? "skills.disable" : "skills.enable")
                  : t("skills.install")}
              </button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal.Root>
  );
}
