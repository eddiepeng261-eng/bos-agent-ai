import { z } from "zod";
import { askQuestionsSchema } from "./ask";
import { APPROVAL_REASON_CODES } from "./permissions";
import { appMessageSchema } from "./messages";

export const uiChoiceSchema = z.object({
  id: z.string(),
  label: z.string(),
  description: z.string().optional(),
  /** Stable dictionary key; the renderer resolves it against the active UI
   * locale and falls back to label when the key is unknown. */
  labelKey: z.string().min(1).max(120).optional(),
});
/** OMP's pinned default theme label for completing a multi-select question. */
export const UI_REQUEST_NEXT_QUESTION_VALUE = "✔ Done selecting";
export const uiRequestSchema = z.object({
  id: z.string().uuid(),
  diagnosticApprovalRef: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  generation: z.number(),
  kind: z.enum([
    "confirm",
    "select",
    "input",
    "editor",
    "secret",
    "manual_code",
  ]),
  title: z.string(),
  message: z.string(),
  options: z.array(z.string()),
  prefill: z.string(),
  choices: z.array(uiChoiceSchema).optional(),
  questions: askQuestionsSchema.optional(),
  askIndex: z.number().int().nonnegative().max(63).optional(),
  selectionMarker: z.enum(["radio", "checkbox"]).optional(),
  checkedIndices: z.array(z.number().int().nonnegative()).max(64).optional(),
  markableCount: z.number().int().nonnegative().max(64).optional(),
  canGoForward: z.boolean().optional(),
  helpText: z.string().max(2000).optional(),
  url: z.string().optional(),
  toolCallId: z.string().optional(),
  /** Native approval metadata, including Worker tools outside the root tool list. */
  toolName: z.string().max(200).optional(),
  toolArgs: z.string().max(100_000).optional(),
  approvalPolicy: z
    .object({
      reason: z.string().max(1000).optional(),
      reasonCode: z.enum(APPROVAL_REASON_CODES).optional(),
      workspacePath: z.string().max(4096).optional(),
    })
    .strict()
    .optional(),
  workerContext: z
    .object({
      taskId: z.string().uuid(),
      workerId: z.string().max(120).nullable(),
      title: z.string().max(180),
    })
    .strict()
    .optional(),
  /** Structured title/message; keys resolve in the renderer against the
   * active UI locale. Raw title/message stay as fallback (third-party
   * extension strings keep their original text). */
  i18n: z
    .object({
      title: appMessageSchema.optional(),
      // Approval content contains the full tool input, not a short UI label.
      // Keep general message params bounded; allow only these named fields to
      // use the existing tool-args/path limits so review text is never cut off.
      message: z
        .union([
          appMessageSchema,
          appMessageSchema.extend({
            key: z.literal("toolApproval.bashReviewCommand"),
            params: z.object({ command: z.string().max(100_000) }).strict(),
          }),
          appMessageSchema.extend({
            key: z.enum([
              "toolApproval.writeWithPath",
              "toolApproval.editWithPath",
            ]),
            params: z.object({ path: z.string().max(4096) }).strict(),
          }),
        ])
        .optional(),
    })
    .strict()
    .optional(),
});
