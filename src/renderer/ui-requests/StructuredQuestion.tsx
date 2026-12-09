import { useTranslation } from "react-i18next";
import type { UiRequestView } from "../../shared/agent";
import { ASK_PREVIOUS } from "../../shared/ask";
import { InlineChoice } from "./InlineChoice";

/** Main owns question progress; PC and App answer the same pending step. */
export function StructuredQuestion({
  request,
  onSubmit,
  heading,
}: {
  request: UiRequestView;
  heading?: string;
  onSubmit: (value: string | boolean | null) => void;
}) {
  const { t } = useTranslation();
  const index = request.askIndex ?? 0;
  const question = request.questions![index];
  const source: UiRequestView = {
    ...request,
    kind: "select",
    choices: request.choices?.map((choice, optionIndex) => ({
      ...choice,
      label:
        choice.label +
        (optionIndex === question.recommended
          ? ` (${t("uiRequest.recommended")})`
          : ""),
    })),
  };
  const editor = request.kind === "editor";
  return (
    <InlineChoice
      key={request.id}
      request={editor ? { ...source, kind: "editor" } : source}
      context={editor ? source : undefined}
      initialValue={source.choices?.[request.checkedIndices?.[0] ?? -1]?.id}
      respond={onSubmit}
      heading={heading}
      onPrevious={index > 0 ? () => onSubmit(ASK_PREVIOUS) : undefined}
    />
  );
}
