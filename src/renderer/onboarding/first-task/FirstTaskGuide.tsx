import { useState } from "react";
import { ArrowRight, FolderPlus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { btn, btnPrimary, btnText } from "../../ui";
import type { FirstTaskCategory } from "./model";
import { FIRST_TASK_CATEGORIES, firstTaskPrompt } from "./model";

export type FirstTaskGuideProps = {
  category: FirstTaskCategory | null;
  draft: string;
  configured: boolean;
  hasResources: boolean;
  projectBound: boolean;
  projectLabel?: string;
  suggestedProjectName?: string;
  requestConfirmed: boolean;
  materialsNeedReadding: boolean;
  busy: boolean;
  onCategoryChange: (category: FirstTaskCategory | null) => void;
  onPickPrompt: (prompt: string) => void;
  onCreateProject: () => void;
  onContinue: () => void;
  onEditRequest: () => void;
  onStart: () => void;
  onConfigure: () => void;
  onSkip: () => Promise<void>;
};

export type FirstTaskGuideController = Omit<
  FirstTaskGuideProps,
  "draft" | "configured" | "hasResources" | "busy" | "onStart" | "onConfigure"
>;

export function FirstTaskGuide({
  category,
  draft,
  configured,
  hasResources,
  projectBound,
  projectLabel,
  requestConfirmed,
  materialsNeedReadding,
  busy,
  onCategoryChange,
  onPickPrompt,
  onCreateProject,
  onContinue,
  onEditRequest,
  onStart,
  onConfigure,
  onSkip,
}: FirstTaskGuideProps) {
  const { t } = useTranslation();
  const [replacement, setReplacement] = useState<string | null>(null);
  const [skipping, setSkipping] = useState(false);
  const [more, setMore] = useState(false);
  const [group, setGroup] = useState(0);
  const hasContent = Boolean(draft.trim() || hasResources);
  const confirmed = requestConfirmed && hasContent;
  const presets: FirstTaskCategory[][] = [
    ["office", "testing", "development"],
    ["product", "design", "operations"],
  ];
  const prompts = category
    ? FIRST_TASK_CATEGORIES.find((item) => item.id === category)!.prompts.map(
        (index) => ({ category, index }),
      )
    : presets[group].map((category) => ({ category, index: 0 }));
  const choosePrompt = (key: string) => {
    const prompt = t(key);
    if (draft.trim() && draft !== prompt) setReplacement(prompt);
    else onPickPrompt(prompt);
  };
  return (
    <section
      aria-labelledby="first-task-title"
      className="mx-auto mb-5 w-full max-w-[832px] px-3 py-5 text-left sm:px-6"
      data-testid="first-task-guide"
    >
      <div className="mb-6 flex items-center justify-between gap-4">
        <h1
          id="first-task-title"
          className="m-0 text-sm font-medium text-muted"
        >
          {t("firstTask.title")}
        </h1>
        <button
          type="button"
          className={`${btnText} text-xs`}
          disabled={skipping || busy}
          onClick={() => {
            setSkipping(true);
            void onSkip().finally(() => setSkipping(false));
          }}
          data-testid="first-task-skip"
        >
          {t("firstTask.skip")}
        </button>
      </div>
      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-surface text-sm font-semibold"
        >
          B
        </span>
        <div className="min-w-0 flex-1">
          <p className="m-0 text-xs font-medium text-muted">BosAgent</p>
          <p className="mt-2 mb-1 text-lg font-medium text-foreground">
            {t("firstTask.hello")}
          </p>
          <p className="m-0 text-sm leading-relaxed text-muted">
            {t("firstTask.description")}
          </p>
          {!confirmed && (
            <>
              <div
                className="mt-4 flex flex-wrap gap-2"
                data-testid="first-task-examples"
              >
                {prompts.map(({ category: id, index }) => (
                  <button
                    key={`${id}-${index}`}
                    type="button"
                    className={`${btn} max-w-full rounded-xl px-3 py-2 text-left text-xs whitespace-normal`}
                    disabled={busy}
                    onClick={() => choosePrompt(firstTaskPrompt(id, index))}
                    data-testid={`first-task-example-${id}-${index}`}
                  >
                    {t(`firstTask.exampleLabels.${id}.${index}`)}
                  </button>
                ))}
              </div>
              <div className="mt-2 flex flex-wrap gap-3">
                <button
                  type="button"
                  className={`${btnText} text-xs`}
                  onClick={() => {
                    onCategoryChange(null);
                    setGroup((group + 1) % presets.length);
                  }}
                >
                  {t("firstTask.shuffle")}
                </button>
                <button
                  type="button"
                  className={`${btnText} text-xs`}
                  aria-expanded={more}
                  onClick={() => setMore(!more)}
                  data-testid="first-task-more"
                >
                  {t("firstTask.more")}
                </button>
              </div>
              {more && (
                <div
                  className="mt-3 flex flex-wrap gap-2"
                  aria-label={t("firstTask.chooseCategory")}
                >
                  {FIRST_TASK_CATEGORIES.map(({ id }) => (
                    <button
                      type="button"
                      key={id}
                      aria-pressed={category === id}
                      className={`${btn} rounded-lg text-xs`}
                      onClick={() => {
                        setReplacement(null);
                        onCategoryChange(category === id ? null : id);
                      }}
                      data-testid={`first-task-category-${id}`}
                    >
                      {t(`firstTask.categories.${id}`)}
                    </button>
                  ))}
                </div>
              )}
              {replacement && (
                <div
                  className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-border p-3"
                  role="group"
                  aria-label={t("firstTask.replaceAria")}
                >
                  <span className="mr-auto text-xs text-muted">
                    {t("firstTask.replaceQuestion")}
                  </span>
                  <button
                    type="button"
                    className={`${btn} text-xs`}
                    onClick={() => setReplacement(null)}
                    data-testid="first-task-keep-draft"
                  >
                    {t("firstTask.keepDraft")}
                  </button>
                  <button
                    type="button"
                    className={`${btnPrimary} text-xs`}
                    onClick={() => {
                      onPickPrompt(replacement);
                      setReplacement(null);
                    }}
                    data-testid="first-task-replace-draft"
                  >
                    {t("firstTask.replaceDraft")}
                  </button>
                </div>
              )}
              <div
                className="mt-5 flex flex-wrap items-center gap-3"
                data-testid="first-task-request-needed"
              >
                <span className="mr-auto text-xs text-muted">
                  {t("firstTask.continueHint")}
                </span>
                <button
                  type="button"
                  className={`${btnPrimary} rounded-xl px-4 py-2 text-sm`}
                  disabled={busy || !hasContent}
                  onClick={onContinue}
                  data-testid="first-task-continue"
                >
                  {t("firstTask.continue")}
                  <ArrowRight size={14} aria-hidden="true" />
                </button>
              </div>
            </>
          )}
        </div>
      </div>
      {confirmed && (
        <>
          <div
            className="mt-6 ml-11 flex flex-col items-end gap-1"
            data-testid="first-task-user-request"
          >
            <p className="m-0 max-w-full rounded-2xl rounded-tr-sm bg-surface px-4 py-3 text-sm whitespace-pre-wrap break-words text-foreground">
              {draft.trim() || t("firstTask.resourcesRequest")}
            </p>
            <button
              type="button"
              className={`${btnText} text-xs`}
              disabled={busy}
              onClick={onEditRequest}
              data-testid="first-task-edit-request"
            >
              {t("firstTask.editRequest")}
            </button>
          </div>
          <div className="mt-6 flex items-start gap-3">
            <span
              aria-hidden="true"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-surface text-sm font-semibold"
            >
              B
            </span>
            <div className="min-w-0 flex-1">
              <p className="m-0 text-xs font-medium text-muted">BosAgent</p>
              <p
                className="mt-2 mb-2 text-sm leading-relaxed text-foreground"
                role="status"
              >
                {t(
                  projectBound
                    ? "firstTask.projectReadyDescription"
                    : "firstTask.projectQuestion",
                )}
              </p>
              <div className="rounded-xl border border-border bg-surface/60 p-4">
                <p className="mt-0 mb-3 text-xs leading-relaxed text-muted">
                  {projectBound
                    ? projectLabel || t("firstTask.projectReady")
                    : t("firstTask.projectExplanation")}
                </p>
                {projectBound ? (
                  <button
                    type="button"
                    className={`${btnPrimary} rounded-xl px-4 py-2 text-sm`}
                    disabled={busy || !hasContent}
                    onClick={configured ? onStart : onConfigure}
                    data-testid="first-task-start"
                  >
                    {t(configured ? "firstTask.start" : "firstTask.configure")}
                  </button>
                ) : (
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      className={`${btnPrimary} rounded-xl px-4 py-2 text-sm`}
                      disabled={busy}
                      onClick={onCreateProject}
                      data-testid="first-task-create-project"
                    >
                      <FolderPlus size={15} aria-hidden="true" />
                      {t("firstTask.createProjectNext")}
                    </button>
                    <button
                      type="button"
                      className={`${btnText} text-xs`}
                      disabled={busy || !hasContent}
                      onClick={configured ? onStart : onConfigure}
                      data-testid="first-task-start-without-project"
                    >
                      {t(
                        configured
                          ? "firstTask.startWithoutProject"
                          : "firstTask.configureWithoutProject",
                      )}
                    </button>
                    <p className="m-0 w-full text-xs leading-relaxed text-muted">
                      {t("firstTask.noProjectDescription")}
                    </p>
                  </div>
                )}
              </div>
            </div>
          </div>
        </>
      )}
      {materialsNeedReadding && !hasResources && (
        <p
          className="mt-3 ml-11 rounded-lg border border-warning/20 bg-warning-soft px-3 py-2 text-xs text-warning-soft-foreground"
          role="status"
          data-testid="first-task-materials-recovery"
        >
          {t("firstTask.materialsNeedReadding")}
        </p>
      )}
    </section>
  );
}
