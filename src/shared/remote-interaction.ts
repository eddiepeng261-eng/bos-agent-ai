import { z } from "zod";
import { remoteProtocol, remoteUint64 } from "./remote-command";
import { UI_REQUEST_NEXT_QUESTION_VALUE, uiChoiceSchema, type UiRequest } from "./agent";

const revision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const presentation = {
  kind: z.enum(["confirm", "select", "input", "editor"]),
  title: z.string(), message: z.string(), options: z.array(z.string()),
  choices: z.array(uiChoiceSchema.extend({ is_other: z.boolean().optional() })).optional(),
  tool_name: z.string().max(200).optional(), tool_args: z.string().max(100000).optional(),
  selection_marker: z.enum(["radio", "checkbox"]).optional(),
  checked_indices: z.array(z.number().int().nonnegative()).max(64).optional(),
  can_go_forward: z.boolean().optional(), help_text: z.string().max(2000).optional(),
};
const target = { interaction_id: z.string().uuid(), generation: revision, sequence: revision };
const envelope = {
  protocol: z.literal(remoteProtocol), event_id: z.string().uuid(),
  pc_device_id: remoteUint64, feed_id: remoteUint64,
};
export const remoteInteractionEventSchema = z.discriminatedUnion("name", [
  z.object({ ...envelope, name: z.literal("interaction.request"), args: z.object({ ...target, ...presentation }).strict() }).strict(),
  z.object({ ...envelope, name: z.literal("interaction.resolved"),
    args: z.object({ ...target, reason: z.literal("no_longer_pending") }).strict() }).strict(),
]).refine(event => JSON.stringify(event).length <= 100000, "interaction_event_too_large");
export type RemoteInteractionEvent = z.infer<typeof remoteInteractionEventSchema>;

/** One allowlist for state queries and active pushes. Secrets/prefill never cross. */
export function remoteInteraction(request: UiRequest) {
  if (request.kind === "secret" || request.kind === "manual_code") return null;
  // Native OMP consumes the offered option value, never its display label.
  const nativeOther = request.kind === "select" && !request.toolName && !request.toolCallId &&
    !request.approvalPolicy && request.options.includes("Other (type your own)")
    ? "Other (type your own)" : undefined;
  // Native asks normally have only options. Add remote choices without changing
  // the local projection or treating the checkbox completion action as an answer.
  const sourceChoices = request.choices?.length ? request.choices : nativeOther
    ? request.options.filter(option => request.selectionMarker !== "checkbox" || option !== UI_REQUEST_NEXT_QUESTION_VALUE).map(option => ({ id: option, label: option }))
    : request.choices;
  const choices = sourceChoices?.map(choice => ({ ...choice,
    ...(nativeOther !== undefined && choice.id === nativeOther ? { is_other: true } : {}),
  }));
  return { id: request.id, generation: request.generation, kind: request.kind,
    title: request.title, message: request.message, options: request.options,
    ...(choices ? { choices } : {}),
    ...(request.toolName ? { tool_name: request.toolName } : {}),
    ...(request.toolArgs ? { tool_args: request.toolArgs } : {}),
    ...(request.selectionMarker ? { selection_marker: request.selectionMarker } : {}),
    ...(request.checkedIndices ? { checked_indices: request.checkedIndices } : {}),
    ...(request.canGoForward !== undefined ? { can_go_forward: request.canGoForward } : {}),
    ...(request.helpText ? { help_text: request.helpText } : {}),
  };
}
