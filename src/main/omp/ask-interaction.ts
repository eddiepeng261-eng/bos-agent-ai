import {
  ASK_OTHER,
  ASK_PREVIOUS,
  parseAskAnswers,
  validateAskAnswer,
  type AskAnswer,
  type AskQuestion,
} from "../../shared/ask";
import {
  UI_REQUEST_NEXT_QUESTION_VALUE,
  type UiRequest,
} from "../../shared/agent";

export type AskProgress = {
  index: number;
  answers: AskAnswer[];
  editing: boolean;
};
export function initialAskProgress(
  questions: readonly AskQuestion[],
): AskProgress {
  return {
    index: 0,
    answers: questions.map((question) => ({
      id: question.id,
      selectedOptions: question.form?.selected ?? [],
      ...(question.form?.inputType
        ? { customInput: question.form.prefill ?? "" }
        : {}),
    })),
    editing: !!questions[0]?.form?.inputType,
  };
}
const choiceId = (index: number) => `bosagent.ask.option.${index}`;

/** Both PC and App consume the same active question and committed selections. */
export function askPresentation(
  questions: readonly AskQuestion[],
  progress: AskProgress,
): Pick<
  UiRequest,
  | "kind"
  | "title"
  | "message"
  | "options"
  | "choices"
  | "prefill"
  | "selectionMarker"
  | "checkedIndices"
  | "canGoForward"
  | "askIndex"
> {
  const question = questions[progress.index],
    answer = progress.answers[progress.index];
  const custom =
    question.form?.inputType || question.form?.allowCustom === false
      ? []
      : [ASK_OTHER];
  return {
    kind: progress.editing ? "editor" : "select",
    askIndex: progress.index,
    title:
      question.question +
      (questions.length > 1
        ? ` (${progress.index + 1}/${questions.length})`
        : ""),
    message: question.header ?? "",
    prefill: answer.customInput ?? "",
    options: [...question.options.map((option) => option.label), ...custom],
    choices: [
      ...question.options.map((option, index) => ({
        id: choiceId(index),
        label: option.label,
        description: option.description,
      })),
      ...custom.map((label) => ({ id: label, label })),
    ],
    selectionMarker: question.multi ? "checkbox" : "radio",
    checkedIndices: question.options.flatMap((option, index) =>
      answer.selectedOptions.includes(option.label) ? [index] : [],
    ),
    canGoForward:
      question.form?.required === false ||
      (!!question.multi && answer.selectedOptions.length > 0),
  };
}

/** Intermediate steps never cross native RPC; final answers use the existing validator. */
export function answerAsk(
  questions: readonly AskQuestion[],
  current: AskProgress,
  value: string | boolean | null,
  otherText?: string,
): { progress: AskProgress } | { answers: AskAnswer[] } {
  const progress = structuredClone(current),
    question = questions[progress.index];
  const answer = progress.answers[progress.index];
  if (value === ASK_PREVIOUS && otherText === undefined && progress.index > 0) {
    progress.index--;
    progress.editing =
      !!questions[progress.index].form?.inputType ||
      !!progress.answers[progress.index].customInput;
    return { progress };
  }
  if (progress.editing && value === null && otherText === undefined) {
    progress.editing = false;
    return { progress };
  }
  if (typeof value !== "string")
    throw new Error("Invalid question answer selection");
  // Preserve compatibility with PC clients already submitting the full answer array.
  if (!progress.editing && value.startsWith("[") && otherText === undefined)
    return { answers: parseAskAnswers(questions, value) };
  if (otherText !== undefined && (value !== ASK_OTHER || progress.editing))
    throw new Error("Invalid question Other response");
  if (
    (otherText !== undefined || (!progress.editing && value === ASK_OTHER)) &&
    question.form?.allowCustom === false
  )
    throw new Error("This form field does not accept custom answers");
  if (value === ASK_OTHER && !progress.editing && otherText === undefined) {
    progress.editing = true;
    return { progress };
  }
  if (progress.editing || otherText !== undefined) {
    const raw = otherText ?? value;
    const text = question.form?.inputType ? raw : raw.trim();
    if (
      (!text.trim() && question.form?.required !== false) ||
      text.length > 20_000
    )
      throw new Error("Invalid question custom answer");
    answer.customInput = text;
    if (!question.multi) answer.selectedOptions = [];
  } else if (
    value === UI_REQUEST_NEXT_QUESTION_VALUE &&
    (question.multi || question.form?.required === false)
  ) {
    if (!answer.selectedOptions.length && question.form?.required !== false)
      throw new Error("Question selection is empty");
  } else {
    const index = question.options.findIndex(
      (_, index) => choiceId(index) === value,
    );
    if (index < 0) throw new Error("Invalid question answer selection");
    const label = question.options[index].label;
    if (question.multi) {
      answer.selectedOptions = answer.selectedOptions.includes(label)
        ? answer.selectedOptions.filter((selected) => selected !== label)
        : [...answer.selectedOptions, label];
      return { progress };
    }
    answer.selectedOptions = [label];
    delete answer.customInput;
  }
  validateAskAnswer(question, answer);
  if (progress.index === questions.length - 1)
    return {
      answers: parseAskAnswers(questions, JSON.stringify(progress.answers)),
    };
  progress.index++;
  progress.editing =
    !!questions[progress.index].form?.inputType ||
    !!progress.answers[progress.index].customInput;
  return { progress };
}
