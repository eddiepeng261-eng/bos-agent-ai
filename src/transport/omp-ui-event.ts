import { isRecord, type OmpServerFrame } from "../shared/omp-protocol";
import { UI_REQUEST_NEXT_QUESTION_VALUE } from "../shared/agent";
import { askQuestionsSchema } from "../shared/ask";
import { parseOmpForm } from "./omp-form";
import { MEMORY_RECALL_NOTICE } from "../shared/global-memory";
import type { BosagentRuntimeEvent } from "./omp-event-projector";

/** HTML ask puts context before the final question. Bound context first. */
function promptTitle(title: string): string {
  if (title.length <= 500) return title;
  const split = title.lastIndexOf("\n\n");
  if (split < 0) return title.slice(0, 500);
  const question = title.slice(split + 2);
  if (question.length >= 497) return question.slice(0, 500);
  return `${title.slice(0, 497 - question.length)}…\n\n${question}`;
}

export function projectOmpUiFrame(
  sessionId: string,
  frame: OmpServerFrame,
): BosagentRuntimeEvent | null {
  if (
    frame.type === "extension_ui_request" &&
    typeof frame.id === "string" &&
    frame.id.length <= 200
  ) {
    if (frame.method === "notify" && frame.message === MEMORY_RECALL_NOTICE)
      return { sessionId, type: "runtime.status", status: "memory-recall-unavailable" };
    if (frame.method === "form") {
      // HTML is inert transport input, never a Renderer surface or an approval.
      const form = frame.bosagentApproval ? undefined : parseOmpForm(frame.html);
      if (!form) return null;
      return { sessionId, type: "runtime.ui-request", requestId: frame.id,
        method: "ask", title: form.questions[0].question, questions: form.questions };
    }
    if (frame.method === "ask") {
      const questions = askQuestionsSchema.safeParse(frame.questions);
      if (!questions.success) return null;
      return {
        sessionId,
        type: "runtime.ui-request",
        requestId: frame.id,
        method: "ask",
        title: questions.data[0].question,
        questions: questions.data,
      };
    }
    if (
      frame.method === "cancel" &&
      typeof frame.targetId === "string" &&
      frame.targetId.length <= 200
    ) {
      return {
        sessionId,
        type: "runtime.ui-cancel",
        requestId: frame.targetId,
      };
    }
    if (
      frame.method === "confirm" &&
      typeof frame.title === "string" &&
      typeof frame.message === "string"
    ) {
      return {
        sessionId,
        type: "runtime.ui-request",
        requestId: frame.id,
        method: "confirm",
        title: frame.title.slice(0, 500),
        message: frame.message.slice(0, 4000),
      };
    }
    if (
      frame.method === "select" &&
      typeof frame.title === "string" &&
      Array.isArray(frame.options) &&
      frame.options.length <= 64 &&
      frame.options.every((option) => typeof option === "string")
    ) {
      const options = frame.options as string[];
      const selectionMarker =
        frame.selectionMarker === "checkbox" ||
        frame.selectionMarker === "radio"
          ? frame.selectionMarker
          : undefined;
      const checkedIndices = Array.isArray(frame.checkedIndices)
        ? frame.checkedIndices
            .filter(
              (index): index is number =>
                Number.isInteger(index) && index >= 0 && index < options.length,
            )
            .slice(0, 64)
        : undefined;
      const markableCount =
        typeof frame.markableCount === "number" &&
        Number.isInteger(frame.markableCount) &&
        frame.markableCount >= 0 &&
        frame.markableCount <= options.length
          ? frame.markableCount
          : undefined;
      const helpText =
        typeof frame.helpText === "string"
          ? frame.helpText.slice(0, 2000)
          : undefined;
      // OMP's paged multi-question ask UI exposes forward navigation through
      // the selector's right-arrow callback. The desktop bridge can only send
      // a selected value, so provide OMP's own "Done selecting" label. Its
      // multi-select handler ends the current question without adding a choice.
      const canGoForward =
        selectionMarker === "checkbox" &&
        options.length < 64 &&
        typeof frame.title === "string" &&
        /\(\d+\/\d+\)\s*$/.test(frame.title) &&
        Boolean(helpText?.includes("question"));
      const projectedOptions = [...options];
      if (
        canGoForward &&
        !projectedOptions.includes(UI_REQUEST_NEXT_QUESTION_VALUE)
      )
        projectedOptions.push(UI_REQUEST_NEXT_QUESTION_VALUE);
      const approval = frame.bosagentApproval;
      const metadata =
        isRecord(approval) &&
        typeof approval.toolCallId === "string" &&
        approval.toolCallId.length <= 200 &&
        typeof approval.toolName === "string" &&
        approval.toolName.length <= 200 &&
        typeof approval.providerSafety === "boolean"
          ? {
              toolCallId: approval.toolCallId,
              toolName: approval.toolName,
              providerSafety: approval.providerSafety,
            }
          : undefined;
      return {
        sessionId,
        type: "runtime.ui-request",
        requestId: frame.id,
        method: "select",
        title: metadata ? frame.title.slice(0, 500) : promptTitle(frame.title),
        options: projectedOptions.map((option) => option.slice(0, 500)),
        ...(selectionMarker ? { selectionMarker } : {}),
        ...(checkedIndices ? { checkedIndices } : {}),
        ...(markableCount !== undefined ? { markableCount } : {}),
        ...(canGoForward ? { canGoForward } : {}),
        ...(helpText ? { helpText } : {}),
        ...(metadata
          ? {
              toolCallId: metadata.toolCallId,
              toolName: metadata.toolName,
              providerSafety: metadata.providerSafety,
              message: frame.title.slice(0, 4000),
              ...(isRecord(approval) && approval.source === "eval-prelude"
                ? { approvalSource: "eval-prelude" as const }
                : {}),
              ...(isRecord(approval) &&
              typeof approval.toolArgs === "string" &&
              approval.toolArgs.length <= 200_000
                ? { approvalArgs: approval.toolArgs }
                : {}),
              ...(isRecord(approval) &&
              typeof approval.subagentId === "string" &&
              approval.subagentId.length > 0 &&
              approval.subagentId.length <= 200
                ? { nativeSubagentId: approval.subagentId }
                : {}),
            }
          : {}),
      };
    }
    if (
      frame.method === "input" &&
      frame.secret !== true &&
      typeof frame.title === "string"
    ) {
      return {
        sessionId,
        type: "runtime.ui-request",
        requestId: frame.id,
        method: "input",
        title: promptTitle(frame.title),
        ...(typeof frame.placeholder === "string"
          ? { placeholder: frame.placeholder.slice(0, 500) }
          : {}),
      };
    }
    // Textareas and prefilled HTML inputs use editor; legacy ask uses it for Other.
    if (frame.method === "editor" && typeof frame.title === "string") {
      return {
        sessionId,
        type: "runtime.ui-request",
        requestId: frame.id,
        method: "editor",
        title: promptTitle(frame.title),
        ...(typeof frame.prefill === "string"
          ? { prefill: frame.prefill.slice(0, 20_000) }
          : {}),
      };
    }
  }
  return null;
}
