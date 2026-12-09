import { z } from "zod";

export const ASK_OTHER = "Other (type your own)";
/** Boolean navigation cannot collide with a custom text answer. */
export const ASK_PREVIOUS = false;

export const askQuestionsSchema = z
  .array(
    z.object({
      id: z.string().min(1).max(200),
      question: z.string().min(1).max(4000),
      header: z.string().max(200).optional(),
      options: z
        .array(
          z.object({
            label: z.string().min(1).max(500),
            description: z.string().max(4000).optional(),
            preview: z.string().max(20_000).optional(),
          }),
        )
        .max(64),
      /** Plain-data form constraints, never HTML or executable validation. */
      form: z
        .object({
          required: z.boolean(),
          allowCustom: z.boolean(),
          inputType: z
            .enum([
              "text",
              "textarea",
              "number",
              "range",
              "email",
              "url",
              "tel",
              "search",
            ])
            .optional(),
          prefill: z.string().max(20_000).optional(),
          selected: z.array(z.string().max(500)).max(64).optional(),
          min: z.number().finite().optional(),
          max: z.number().finite().optional(),
          minLength: z.number().int().nonnegative().optional(),
          maxLength: z.number().int().nonnegative().optional(),
        })
        .strict()
        .optional(),
      multi: z.boolean().optional(),
      recommended: z.number().int().nonnegative().max(63).optional(),
    }),
  )
  .min(1)
  .max(64)
  .superRefine((questions, context) => {
    if (
      new Set(questions.map((question) => question.id)).size !==
      questions.length
    )
      context.addIssue({ code: "custom", message: "Duplicate question IDs" });
    for (const question of questions) {
      if (!question.options.length && !question.form?.inputType)
        context.addIssue({
          code: "custom",
          message: "Question needs options or a text field",
        });
      if (
        new Set(question.options.map((option) => option.label)).size !==
        question.options.length
      )
        context.addIssue({
          code: "custom",
          message: "Duplicate answer options",
        });
    }
  });
export type AskQuestion = z.infer<typeof askQuestionsSchema>[number];
export type AskAnswer = {
  id: string;
  selectedOptions: string[];
  customInput?: string;
};
const answersSchema = z
  .array(
    z
      .object({
        id: z.string().max(200),
        selectedOptions: z.array(z.string().max(500)).max(64),
        customInput: z.string().max(20_000).optional(),
      })
      .strict(),
  )
  .min(1)
  .max(64);

/** Validate the existing string command at Main before crossing native RPC. */
export function parseAskAnswers(
  questions: readonly AskQuestion[],
  value: unknown,
): AskAnswer[] {
  if (typeof value !== "string" || value.length > 200_000)
    throw new Error("Invalid question answers");
  const answers = answersSchema.parse(JSON.parse(value));
  if (answers.length !== questions.length)
    throw new Error("Question answer count changed");
  return answers.map((answer, index) => {
    const question = questions[index];
    return validateAskAnswer(question, answer);
  });
}

/** Validate at each existing question step as well as before the RPC write. */
export function validateAskAnswer(
  question: AskQuestion,
  answer: AskAnswer,
): AskAnswer {
  const selected = answer.selectedOptions;
  const customInput = question.form?.inputType
    ? (answer.customInput ?? "")
    : answer.customInput?.trim() || undefined;
  if (
    answer.id !== question.id ||
    new Set(selected).size !== selected.length ||
    selected.some(
      (label) => !question.options.some((option) => option.label === label),
    ) ||
    (!selected.length &&
      !customInput?.trim() &&
      question.form?.required !== false) ||
    (customInput &&
      question.form?.allowCustom === false &&
      !question.form.inputType) ||
    (!question.multi &&
      (selected.length > 1 || (selected.length > 0 && customInput)))
  )
    throw new Error("Invalid question answer selection");
  const form = question.form;
  if (form?.inputType && customInput?.trim()) {
    if (
      (form.minLength !== undefined && customInput.length < form.minLength) ||
      (form.maxLength !== undefined && customInput.length > form.maxLength)
    )
      throw new Error("Form input length is invalid");
    if (form.inputType === "number" || form.inputType === "range") {
      const value = Number(customInput);
      if (
        !Number.isFinite(value) ||
        (form.min !== undefined && value < form.min) ||
        (form.max !== undefined && value > form.max)
      )
        throw new Error("Form number is invalid");
    }
    if (form.inputType === "email" && !/^[^\s@]+@[^\s@]+$/.test(customInput))
      throw new Error("Form email is invalid");
    if (form.inputType === "url" && !URL.canParse(customInput))
      throw new Error("Form URL is invalid");
  }
  return {
    id: answer.id,
    selectedOptions: selected,
    ...(customInput !== undefined ? { customInput } : {}),
  };
}
