import type { OmpExtensionUiResponse, OmpServerFrame } from "../../shared/omp-protocol";
import { parseAskAnswers, type AskQuestion } from "../../shared/ask";
import { parseOmpForm, ompFormData, type OmpForm } from "../../transport/omp-form";
import type { OmpScheduledToolHooks } from "./host-tool-hooks";
import type { BosagentRuntimeEvent } from "../../transport/omp-event-projector";

type UiEvent = Extract<BosagentRuntimeEvent, { type: "runtime.ui-request" }>;

// Private OMP RPC answer. The bundled approval wrapper rejects it with the busy reason.
export const OMP_COMPUTER_BUSY_DENIAL = "Deny: COMPUTER_BUSY";

type PendingUiRequest = {
  method: "confirm" | "select" | "input" | "editor" | "ask" | "form";
  form?: OmpForm;
  title: string;
  selectionMarker?: "radio" | "checkbox";
  options?: string[];
  questions?: AskQuestion[];
  approval?: boolean;
  nativeSubagentId?: string;
  scheduledApproval?: Promise<void>;
  hostTools?: OmpScheduledToolHooks;
  presentation?: UiEvent;
};
/** Host preparation failed before any decision could be applied. The request is
 * no longer answerable, so Main ends it instead of leaving a dead approval card. */
export class ApprovalPreparationError extends Error {
  constructor(cause?: unknown) {
    super("本次操作未准备成功，请求已取消。请重新发起操作。", { cause });
    this.name = "ApprovalPreparationError";
  }
}
export function isApprovalPreparationError(error: unknown): error is ApprovalPreparationError {
  return error instanceof ApprovalPreparationError;
}
type OtherFollowup = {
  originalId: string;
  title: string;
  inputTitle?: string;
  text: string;
  promptId?: string;
  done: Promise<void>;
  finish(error?: unknown): void;
};
type Options = {
  send(response: OmpExtensionUiResponse): Promise<void>;
  available(): boolean;
  consumed(id: string): void;
  sessionId?: string;
  generation?: string;
  timeoutMs?: number;
};

/** One instance per native process. Owns response validation and the bounded
 * Other continuation, before its internal text prompt becomes public UI. */
export class OmpUiRequests {
  readonly pending = new Map<string, PendingUiRequest>();
  private readonly responding = new Set<string>();
  private other?: OtherFollowup;
  private inlineOther?: {
    requestId: string;
    inputTitle: string;
    selection: UiEvent;
    expiresAt: number;
  };
  constructor(private readonly options: Options) {}

  /** Own native response metadata here; presentation contains no raw HTML. */
  register(frame: OmpServerFrame, event: UiEvent, approval: Pick<PendingUiRequest, "scheduledApproval" | "hostTools"> = {}): boolean {
    const form = frame.method === "form" ? parseOmpForm(frame.html) : undefined;
    if (typeof frame.id !== "string" || this.pending.has(frame.id) ||
        (frame.method === "form" && (!form || frame.bosagentApproval)))
      return false;
    this.pending.set(frame.id, {
      ...approval,
      title: typeof frame.title === "string" ? frame.title : event.title,
      approval: Boolean(frame.bosagentApproval),
      method: form ? "form" : frame.method as PendingUiRequest["method"],
      ...(form ? { form } : {}),
      selectionMarker: event.selectionMarker,
      presentation: event,
      questions: event.questions,
      nativeSubagentId: event.nativeSubagentId,
      ...(frame.method === "select" ? { options: event.options } : {}),
    });
    return true;
  }

  clear(): void {
    this.inlineOther = undefined;
    this.other?.finish(new Error("OMP Other follow-up was cancelled"));
    this.pending.clear();
  }

  /** Only the very next interactive request may continue Other. Native HTML ask
   * removes the checkbox count before input; legacy ask uses a prompt editor.
   * No cross-process, approval, parallel UI, or later-title matching is allowed. */
  observe(frame: OmpServerFrame): boolean {
    if (frame.type === "extension_ui_request" && frame.method === "cancel" && typeof frame.targetId === "string")
      this.pending.delete(frame.targetId);
    if (["agent_end", "tool_execution_end"].includes(frame.type) ||
        (frame.type === "extension_ui_request" && frame.method === "cancel"))
      this.inlineOther = undefined;
    const other = this.other;
    if (!other) return false;
    if (!this.options.available() || (!other.promptId && ["agent_end", "tool_execution_end"].includes(frame.type)) ||
        (frame.type === "extension_ui_request" && frame.method === "cancel" &&
          (frame.targetId === other.originalId || frame.targetId === other.promptId))) {
      other.finish(new Error("OMP Other follow-up was cancelled"));
      return false;
    }
    if (other.promptId) return false;
    if (frame.type !== "extension_ui_request" ||
        !["confirm", "select", "input", "editor"].includes(String(frame.method))) return false;
    const matches = (frame.method === "editor" && frame.title === other.title && frame.promptStyle === true) ||
      (frame.method === "input" && other.inputTitle !== undefined && frame.title === other.inputTitle && frame.secret !== true);
    if (!matches ||
        typeof frame.id !== "string" || frame.id === other.originalId || frame.bosagentApproval) {
      other.finish(new Error("OMP Other follow-up does not match the next text prompt"));
      return false;
    }
    other.promptId = frame.id;
    void this.options.send({ type: "extension_ui_response", id: frame.id, value: other.text })
      .then(() => other.finish(), error => other.finish(error));
    return true;
  }

  /** Consume only the next interaction after a desktop Other selection. Keep
   * the raw input pending for RPC validation; only its presentation is editor. */
  present(frame: OmpServerFrame, event: BosagentRuntimeEvent | null | undefined): BosagentRuntimeEvent | null | undefined {
    const other = this.inlineOther;
    this.inlineOther = undefined;
    if (!other || !this.options.available() || Date.now() >= other.expiresAt ||
        event?.type !== "runtime.ui-request" || event.method !== "input" ||
        frame.secret === true || frame.bosagentApproval || event.nativeSubagentId ||
        event.sessionId !== other.selection.sessionId || frame.id === other.requestId ||
        frame.title !== other.inputTitle ||
        [...this.pending.keys()].some(id => id !== other.requestId)) return event;
    return {
      ...event,
      method: "editor",
      title: other.selection.title,
      options: other.selection.options,
      selectionMarker: other.selection.selectionMarker,
      checkedIndices: other.selection.checkedIndices,
    };
  }

  private beginOther(requestId: string, pending: PendingUiRequest, response: OmpExtensionUiResponse, text: string): OtherFollowup {
    if (this.other || this.pending.size !== 1 || pending.method !== "select" || pending.approval ||
        pending.nativeSubagentId || !("value" in response) || response.value !== "Other (type your own)" ||
        !text.trim() || text.length > 100000)
      throw new Error("OMP Other response does not match an exclusive pending selection");
    let resolve!: () => void, reject!: (error: unknown) => void;
    const done = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
    // The text prompt may arrive (or cancellation may reject) before the first write completes.
    void done.catch(() => undefined);
    const timer = setTimeout(() => followup.finish(new Error("OMP Other follow-up timed out")), this.options.timeoutMs ?? 5000);
    const followup: OtherFollowup = {
      originalId: requestId, title: pending.title, text, done,
      ...(pending.selectionMarker ? { inputTitle: pending.selectionMarker === "checkbox"
        ? checkboxInputTitle(pending.title) : pending.title } : {}),
      finish: error => {
        if (this.other !== followup) return;
        this.other = undefined;
        clearTimeout(timer);
        if (error === undefined) resolve(); else reject(error);
      },
    };
    this.other = followup;
    return followup;
  }

  async respond(requestId: string, response: OmpExtensionUiResponse, otherText?: string): Promise<void> {
    const pending = this.pending.get(requestId);
    if (!this.options.available() || !pending || response.id !== requestId ||
        response.type !== "extension_ui_response" || this.responding.has(requestId))
      throw new Error("OMP UI request is no longer pending or is processing");
    const valid = ("cancelled" in response && response.cancelled === true) ||
      (pending.method === "form" && "answers" in response && pending.form !== undefined) ||
      (pending.method === "confirm" && "confirmed" in response) ||
      (pending.method === "ask" && "answers" in response && parseAskAnswers(pending.questions ?? [], JSON.stringify(response.answers)).length > 0) ||
      (pending.method === "select" && "value" in response && (pending.options?.includes(response.value) ||
        (pending.approval && pending.presentation?.toolName === "computer" &&
          pending.options?.includes("Deny") && response.value === OMP_COMPUTER_BUSY_DENIAL))) ||
      ((pending.method === "input" || pending.method === "editor") && "value" in response);
    if (!valid) throw new Error("OMP UI response does not match the pending request");
    // Do not forward arbitrary data, extra fields or a forged timeout flag.
    // Only OMP's own deadline may submit defaults; user cancel is always plain.
    const nativeResponse: OmpExtensionUiResponse = "cancelled" in response
      ? { type: "extension_ui_response", id: requestId, cancelled: true }
      : pending.form && "answers" in response
        ? { type: "extension_ui_response", id: requestId, data: ompFormData(pending.form, response.answers) }
        : response;
    this.responding.add(requestId);
    let followup: OtherFollowup | undefined;
    let inline: typeof this.inlineOther;
    const approved = !("cancelled" in response) && ("confirmed" in response ? response.confirmed : "value" in response && response.value === "Approve");
    const checkPending = () => {
      if (this.pending.get(requestId) !== pending || !this.options.available())
        throw new Error("OMP UI request is no longer pending");
    };
    try {
      // An approval whose host preparation already failed can never succeed.
      // End the native request instead of leaving an unanswerable card; a
      // denial keeps its normal path so the user can still refuse the call.
      if (pending.scheduledApproval) {
        const preparation = await pending.scheduledApproval.then(() => undefined, error => error as unknown);
        if (preparation !== undefined) {
          if (approved) {
            await pending.hostTools?.resolveApproval(this.options.sessionId!, this.options.generation!, requestId, false).catch(() => undefined);
            await this.options.send({ type: "extension_ui_response", id: requestId, cancelled: true });
            this.pending.delete(requestId);
            throw new ApprovalPreparationError(preparation);
          }
        }
      }
      checkPending();
      if (otherText !== undefined) followup = this.beginOther(requestId, pending, response, otherText);
      else if (pending.method === "select" && pending.selectionMarker && pending.presentation &&
          !pending.approval && !pending.nativeSubagentId && this.pending.size === 1 &&
          "value" in response && response.value === "Other (type your own)") {
        inline = {
          requestId,
          inputTitle: pending.selectionMarker === "checkbox" ? checkboxInputTitle(pending.title) : pending.title,
          selection: pending.presentation,
          expiresAt: Date.now() + (this.options.timeoutMs ?? 5000),
        };
        this.inlineOther = inline;
      }
      if (pending.scheduledApproval)
        await pending.hostTools?.resolveApproval(this.options.sessionId!, this.options.generation!, requestId, approved);
      checkPending();
      await this.options.send(nativeResponse);
      this.pending.delete(requestId);
      if (followup) {
        this.options.consumed(requestId);
        await followup.done;
      }
    } catch (error) {
      if (inline && this.inlineOther === inline) this.inlineOther = undefined;
      followup?.finish(error);
      if (pending.scheduledApproval)
        await pending.hostTools?.resolveApproval(this.options.sessionId!, this.options.generation!, requestId, false).catch(() => undefined);
      throw error;
    } finally {
      this.responding.delete(requestId);
    }
  }
}

/** Only the final question has OMP's selection-count prefix; keep context intact. */
function checkboxInputTitle(title: string): string {
  const split = title.lastIndexOf("\n\n");
  const start = split < 0 ? 0 : split + 2;
  return title.slice(0, start) + title.slice(start).replace(/^\(\d+ selected\) /, "");
}
