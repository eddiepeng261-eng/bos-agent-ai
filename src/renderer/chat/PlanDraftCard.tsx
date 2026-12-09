import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { btn, btnPrimary } from "../ui";
import type { PlanDraftView as PlanDraft, PlanStepView as PlanStep } from "../../shared/plan";
import { implementPlanPrompt, planCheckPrompt } from "../../shared/plan";

export function PlanDraftCard({
  draft,
  readOnly,
  onChange,
  onImplement,
  onRunChecks,
}: {
  draft: PlanDraft;
  readOnly: boolean;
  onChange: (draft: PlanDraft) => void;
  onImplement: (prompt: string) => void;
  onRunChecks?: (prompt: string) => void;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState<string | null>(null);
  const included = useMemo(
    () => draft.steps.filter((step) => step.included),
    [draft.steps],
  );
  const checks = planCheckPrompt({ ...draft, steps: included });
  const patch = (id: string, next: Partial<PlanStep>) =>
    onChange({
      ...draft,
      steps: draft.steps.map((step) =>
        step.id === id ? { ...step, ...next } : step,
      ),
    });
  return (
    <section
      className="mb-3 rounded-xl border border-border bg-surface p-3 shadow-card"
      data-testid="plan-draft"
    >
      <header className="mb-2 flex items-center justify-between gap-2">
        <h2 className="m-0 text-[13px] font-semibold text-foreground">
          {t("interfaceCopy.planTitle")}
        </h2>
        {draft.unstructured ? (
          <span className="text-[11px] text-muted">{t("interfaceCopy.unstructured")}</span>
        ) : (
          <span className="text-[11px] text-muted">
            {t("interfaceCopy.stepsSelected", { included: included.length, total: draft.steps.length })}
          </span>
        )}
      </header>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {draft.steps.map((step, index) => (
          <li
            key={step.id}
            className="rounded-lg border border-border bg-background px-2.5 py-2"
          >
            <label className="flex items-start gap-2 text-[13px] text-foreground">
              <input
                type="checkbox"
                className="mt-0.5 h-3.5 w-3.5 accent-accent"
                checked={step.included}
                disabled={readOnly}
                onChange={(event) =>
                  patch(step.id, { included: event.target.checked })
                }
              />
              <span className="min-w-0 flex-1">
                {editing === step.id ? (
                  <input
                    className="w-full rounded-md border border-border bg-surface px-1.5 py-1 text-[13px]"
                    value={step.title}
                    disabled={readOnly}
                    onChange={(event) =>
                      patch(step.id, { title: event.target.value.slice(0, 240) })
                    }
                    onBlur={() => setEditing(null)}
                    autoFocus
                  />
                ) : (
                  <button
                    type="button"
                    className="m-0 border-0 bg-transparent p-0 text-left font-medium enabled:cursor-pointer disabled:cursor-not-allowed!"
                    disabled={readOnly}
                    onClick={() => setEditing(step.id)}
                  >
                    {index + 1}. {step.title || t("interfaceCopy.untitledStep")}
                  </button>
                )}
                {step.files.length > 0 && (
                  <span className="mt-0.5 block text-[11.5px] text-muted">
                    {t("interfaceCopy.plannedFiles", { files: step.files.join(", ") })}
                  </span>
                )}
                {step.check ? (
                  <span className="mt-0.5 block text-[11.5px] text-muted">
                    {t("interfaceCopy.verification", { check: step.check })}
                  </span>
                ) : null}
              </span>
            </label>
          </li>
        ))}
      </ul>
      <div className="mt-2.5 flex flex-wrap gap-2">
        <button
          type="button"
          className={`${btnPrimary} px-2.5 py-1 text-[12px] enabled:cursor-pointer disabled:cursor-not-allowed!`}
          disabled={readOnly || included.length === 0}
          onClick={() => onImplement(implementPlanPrompt(draft))}
        >
          {t("interfaceCopy.implementSteps")}
        </button>
        {checks && onRunChecks && (
          <button
            type="button"
            className={`${btn} px-2.5 py-1 text-[12px] enabled:cursor-pointer disabled:cursor-not-allowed!`}
            disabled={readOnly}
            onClick={() => onRunChecks(checks)}
          >
            {t("interfaceCopy.runChecks")}
          </button>
        )}
      </div>
    </section>
  );
}
