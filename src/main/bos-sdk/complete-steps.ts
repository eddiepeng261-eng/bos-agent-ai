import { createHash, randomUUID } from "node:crypto";
import type { OmpMessageBlock } from "../../shared/omp-message-block";
import type { AgentActivityAnchor } from "../../shared/sdk-agent-activity";
import type { ActivityOperation } from "./activity-anchor";
import type { SdkProcessMessage } from "../../shared/sdk-process-message";
import type { SdkResponseMessage } from "../../shared/sdk-response-message";
import type { BosagentRuntimeEvent } from "../../transport/omp-event-projector";

export type StepOutcome = Extract<SdkProcessMessage, { kind: "turn_end" }>["outcome"];
type Base = { index: number; outcome?: StepOutcome; queued?: boolean; invalid?: boolean; sourceIncomplete?: boolean };
export type ContentStep = Base & {
  kind: "thinking" | "text"; id: string; response: string; messageId: string;
  contentIndex: number; text: string; intermediate?: boolean;
};
export type ToolStep = Base & {
  kind: "tool"; callId: string; started: boolean; name?: string; args?: string; output?: string;
};
export type CompleteStep = ContentStep | ToolStep;
export const safeProcessId = (value: string) => /^[A-Za-z0-9_.:-]{1,128}$/.test(value);
export const sdkProcessToolId = (turnId: string, callId: string): string =>
  `tool:${createHash("sha256").update(turnId).update("\0").update(callId).digest("hex")}`;
const responseId = (value: string) => safeProcessId(value) ? value
  : `response:${createHash("sha256").update(value).digest("hex")}`;

export function hasAssistantProgress(event: BosagentRuntimeEvent): boolean {
  if (event.type === "runtime.tool") return true;
  if (event.type !== "runtime.message" || event.role !== "assistant" || event.stopReason === "error") return false;
  if (event.finalReply || event.text.length > 0) return true;
  if (event.blocks?.some(block => block.type === "tool" || block.text.length > 0)) return true;
  return Boolean(event.parts?.some(part => part.type === "tools" ? part.ids.length > 0 : part.text.length > 0 || part.thinking.length > 0));
}

/** Owns native operation identities, not UI groups or transport message boundaries. */
export class SdkCompleteSteps {
  private readonly content = new Map<string, ContentStep>();
  private readonly tools = new Map<string, ToolStep>();
  private readonly messages = new Map<string, boolean>();
  private latestMessage?: string;
  private latestText?: ContentStep;
  private nextIndex = 0;
  private pending: CompleteStep[] = [];
  private closed = false;

  constructor(private readonly turnId: string, private readonly failure: () => void) {}

  /** Capture position synchronously, before flush/association. Content offsets are
   * UTF-16 code units with SHA-256 of the UTF-8 prefix; a replaced summary cannot
   * validate this evidence and must fall back rather than invent a position. */
  get lastAnchor(): AgentActivityAnchor {
    let latest: CompleteStep | undefined;
    for (const item of [...this.content.values(), ...this.tools.values()])
      if (!latest || item.index > latest.index) latest = item;
    if (!latest) return null;
    if (latest.kind === "tool") return Object.freeze({kind: "tool", id: sdkProcessToolId(this.turnId, latest.callId)});
    return Object.freeze({kind: latest.kind, id: latest.id, offset: latest.text.length,
      prefix_sha256: createHash("sha256").update(latest.text, "utf8").digest("hex")});
  }

  /** Copy authoritative native operations, not SDK transport positions. A gap
   * invalidates the entire sequence; omitting an operation would invent order. */
  activityOperations(): readonly (ActivityOperation & Readonly<{index: number; messageId?: string; contentIndex?: number; callId?: string}>)[] | null {
    const steps = [...this.content.values(), ...this.tools.values()].sort((a, b) => a.index - b.index);
    if (steps.some(step => step.invalid || step.sourceIncomplete)) return null;
    return steps.map(step => step.kind === "tool"
      ? {kind: "tool" as const, id: sdkProcessToolId(this.turnId, step.callId), index: step.index, callId: step.callId}
      : {kind: step.kind, id: step.id, text: step.text, index: step.index,
          messageId: step.messageId, contentIndex: step.contentIndex});
  }

  get candidate(): ContentStep | undefined {
    const item = this.latestText;
    return item && !item.intermediate && !item.invalid && !item.sourceIncomplete && item.text ? item : undefined;
  }
  get awaitingMessageEnd(): boolean {
    return !!this.latestMessage && !this.messages.get(this.latestMessage) && this.candidate?.outcome !== "completed";
  }
  get activeTools(): number { return [...this.tools.values()].filter(item => !item.outcome).length; }
  get thinkingActive(): boolean { return [...this.content.values()].some(item => item.kind === "thinking" && !item.outcome); }
  get responding(): boolean { return !!this.candidate && !this.candidate.outcome; }

  receive(event: BosagentRuntimeEvent): void {
    if (this.closed) return;
    if (event.type === "runtime.message" && event.role === "assistant") this.message(event);
    else if (event.type === "runtime.tool" && event.callId) this.tool(event);
  }

  response(item: ContentStep): SdkResponseMessage {
    return { version: 1, turn_id: this.turnId, response_id: item.response,
      part_id: item.id, part_index: item.index, batch_index: 1, text: item.text };
  }

  takeCompleted(): CompleteStep[] {
    const pending = this.pending;
    this.pending = [];
    return pending;
  }

  /** A terminal projection may contain the last suffix before Host listeners run. */
  updateCandidate(text: string): void {
    const candidate = this.candidate;
    if (candidate && [...this.content.values()].filter(item => item.kind === "text").length === 1 && text.startsWith(candidate.text))
      candidate.text = text;
  }

  finish(outcome: StepOutcome): StepOutcome {
    if (this.closed) return outcome;
    this.closed = true;
    let incomplete = false;
    for (const item of [...this.content.values(), ...this.tools.values()]) {
      if (item.kind === "text" && item === this.candidate && outcome === "completed" && item.outcome === "completed") continue;
      if (!item.outcome) {
        incomplete = true;
        item.outcome = outcome === "completed" ? "unknown" : outcome;
      }
      if (item.outcome === "unknown" || item.sourceIncomplete) incomplete = true;
      if (item.kind === "text") item.intermediate = true;
      this.queue(item);
    }
    return outcome === "completed" && incomplete ? "unknown" : outcome;
  }

  private message(event: Extract<BosagentRuntimeEvent, { type: "runtime.message" }>): void {
    if (!this.messages.has(event.messageId)) {
      this.messages.set(event.messageId, false);
      this.latestMessage = event.messageId;
    }
    const blocks = event.blocks ?? this.legacyBlocks(event);
    for (const block of blocks) {
      if (block.type === "tool") { this.ensureTool(block.callId); continue; }
      const key = `${event.messageId}:${block.contentIndex}:${block.type}`;
      let item = this.content.get(key);
      if (!item) {
        item = { kind: block.type, id: randomUUID(), response: responseId(event.messageId),
          messageId: event.messageId, contentIndex: block.contentIndex, index: this.nextIndex++, text: "" };
        this.content.set(key, item);
        this.laterContent(item);
        if (item.kind === "text") this.latestText = item;
      }
      if (block.truncated) item.sourceIncomplete = true;
      if (item.invalid) continue;
      if (item.outcome) {
        if (block.text !== item.text && !(item.text.startsWith(block.text) && event.phase !== "end")) this.conflict(item);
        continue;
      }
      // A provider-written summary is authoritative only at its own completion.
      // Nothing from this open block has been released to the SDK yet.
      const summaryEnd = block.type === "thinking" && block.summary === true &&
        (event.phase === "end" || (event.thinkingPhase === "thinking_end" &&
          (event.contentIndex !== undefined ? event.contentIndex === block.contentIndex :
            blocks.filter(block => block.type === "thinking").length === 1)));
      if (!block.text.startsWith(item.text) && !summaryEnd) {
        if (item.text.startsWith(block.text) && event.phase !== "end") continue;
        this.conflict(item);
        continue;
      }
      item.text = block.text;
    }
    // A native end identifies one block. Without an index, legacy frames may
    // close only a single matching open block; never close adjacent blocks by guess.
    for (const kind of ["thinking", "text"] as const) {
      const phaseEnd = kind === "thinking" ? event.thinkingPhase === "thinking_end" : event.textPhase === "text_end";
      const matching = [...this.content.values()].filter(item => item.messageId === event.messageId && item.kind === kind && !item.outcome);
      for (const item of matching) {
        if (event.phase === "end" || (phaseEnd && (event.contentIndex !== undefined
          ? event.contentIndex === item.contentIndex : matching.length === 1))) {
          item.outcome = item.invalid || item.sourceIncomplete ? "unknown"
            : event.phase === "end" && event.stopReason === "error" ? "failed" : "completed";
          this.queue(item);
        }
      }
    }
    if (event.phase === "end") this.messages.set(event.messageId, true);
  }

  private legacyBlocks(event: Extract<BosagentRuntimeEvent, { type: "runtime.message" }>): OmpMessageBlock[] {
    const blocks: OmpMessageBlock[] = [];
    for (const part of event.parts ?? []) {
      if (part.type === "tools") for (const callId of part.ids) blocks.push({ type: "tool", contentIndex: 0, callId });
      else if (part.type === "text") {
        if (part.thinking) blocks.push({ type: "thinking", contentIndex: part.contentIndex ?? 0, text: part.thinking });
        if (part.text) blocks.push({ type: "text", contentIndex: part.contentIndex ?? 0, text: part.text });
      }
    }
    if (event.text && !blocks.some(block => block.type === "text")) blocks.push({ type: "text", contentIndex: 0, text: event.text });
    return blocks;
  }

  private ensureTool(callId: string): ToolStep {
    let item = this.tools.get(callId);
    if (!item) {
      item = { kind: "tool", index: this.nextIndex++, callId, started: false };
      this.tools.set(callId, item);
      this.laterContent(item);
    }
    return item;
  }

  private tool(event: Extract<BosagentRuntimeEvent, { type: "runtime.tool" }>): void {
    const item = this.ensureTool(event.callId!);
    if (item.outcome) return;
    if (event.phase === "start") item.started = true;
    if (event.name && !item.name) item.name = event.name;
    if (event.detailTruncated) item.sourceIncomplete = true;
    if (event.args && !item.args) item.args = event.args;
    if (event.output !== undefined) item.output = event.output;
    if (event.phase === "end") {
      item.outcome = item.sourceIncomplete ? "unknown" : event.isError ? "failed" : item.started ? "completed" : "unknown";
      this.queue(item);
    }
  }
  private laterContent(item: CompleteStep): void {
    if (this.latestText && item.index > this.latestText.index) {
      this.latestText.intermediate = true;
      this.queue(this.latestText);
    }
  }

  private queue(item: CompleteStep): void {
    if (!item.outcome || item.queued || (item.kind === "text" && !item.intermediate)) return;
    if ((item.kind === "text" || item.kind === "thinking") && !item.text) return;
    item.queued = true;
    this.pending.push(item);
  }

  private conflict(item: ContentStep): void {
    if (item.invalid) return;
    item.invalid = true;
    item.outcome = "unknown";
    try { this.failure(); } catch { /* Diagnostics cannot interrupt the model. */ }
    this.queue(item);
  }
}
