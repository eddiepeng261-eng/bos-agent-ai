import type { ReplySyncFailureReason } from "../../shared/host-failure-diagnostics";
import { describeReplyWrite, type ReplySyncFailureContext, type SdkReplyWrite } from "./reply-sync-diagnostics";
import { randomUUID } from "node:crypto";
import { encodeProcessBatch, type SdkProcessBatchStep } from "../../shared/sdk-process-batch";
import { encodeProcessMessage, type SdkProcessMessage } from "../../shared/sdk-process-message";
import type { BosagentRuntimeEvent } from "../../transport/omp-event-projector";
import { hasAssistantProgress, SdkCompleteSteps, safeProcessId, sdkProcessToolId, type CompleteStep, type StepOutcome } from "./complete-steps";
import type { SdkStreamBatcher, SdkProcessThread } from "./stream-batcher";
import { sdkToolSummary } from "./tool-summary";

type Payload = SdkProcessMessage extends infer T ? T extends SdkProcessMessage
  ? Omit<T, "version" | "turn_id" | "run_ref" | "record_id" | "seq" | "last_seq"> : never : never;
type ProcessState = Extract<SdkProcessMessage, { kind: "state" }>["state"];

export const completeStepBatchPolicy = {
  intervalMs: 5000,
  // Reserved, disabled: a future size policy must first define how to handle a
  // single oversized operation. Never split an unfinished step or flush early.
  // SDK hard limits and native source-content protections remain in force.
  size: { enabled: false, maxBatchBytes: 8 * 1024 },
} as const;

type ProcessRecord = { text: string; kind: NonNullable<NonNullable<ReplySyncFailureContext["attempt"]>["processRecord"]>;
  ext?: Readonly<Record<string, unknown>> };
type ProcessBatch = { operationId: string; index: number; started: number };
const MAX_BATCH_STEPS = 256;
const MAX_BATCH_RECORDS = 2048;
const TARGET_BATCH_CHARS = 48_000;

/** Release completed operations as a root V1 anchor followed by BOSAGENT_PROCESS_BATCH_V1 packets. */
export class SdkProcessSync {
  readonly steps: SdkCompleteSteps;
  private readonly requests = new Set<string>();
  private pendingState?: ProcessState;
  private lastSentState?: ProcessState;
  private currentState?: ProcessState;
  private tail = Promise.resolve();
  private seq = 0;
  private wireBatchIndex = 0;
  private hasProcess = false;
  private anchorQueued = false;
  private anchorDone = false;
  private anchorResolvers: Array<() => void> = [];
  private readonly thread: SdkProcessThread;
  private queued = 0;
  private batchIndex = 0;
  private finished = false;
  private pendingError = false;
  private failed = false;
  private writeFailed = false;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private readonly options: {
    streams: SdkStreamBatcher; feedId: string; parent: Promise<string>;
    turnId: string; runRef: string; failure: (reason: ReplySyncFailureReason, context?: ReplySyncFailureContext) => void;
    /** Assistant coordination waits for both logical settlement and complete text. */
    deferSettlement?: boolean;
  }) {
    this.thread = options.streams.createProcessThread();
    this.steps = new SdkCompleteSteps(options.turnId, () => this.reportFailure("sync_content_conflict"));
  }

  get turnId(): string { return this.options.turnId; }

  observe(state: { status: string; busy: boolean }): void {
    if (!this.finished && state.busy && state.status === "running" && this.requests.size) {
      this.requests.clear();
      this.updateState();
    }
  }

  receive(event: BosagentRuntimeEvent): void {
    if (this.finished) return;
    this.steps.receive(event);
    if (event.type === "runtime.message" && event.role === "assistant" && event.stopReason === "error")
      this.pendingError = true;
    else if (hasAssistantProgress(event))
      this.pendingError = false;
    switch (event.type) {
      case "runtime.activity":
        if (event.activity === "started") this.state("processing");
        break;
      case "runtime.ui-request": this.requests.add(event.requestId); break;
      case "runtime.ui-cancel": this.requests.delete(event.requestId); break;
      case "runtime.settled":
        if (!this.options.deferSettlement) this.finish(this.pendingError ? "failed" : "completed");
        break;
      case "runtime.status":
        if (!this.options.deferSettlement && event.status === "interrupted")
          this.finish(event.reason === "user_stop" ? "stopped" : "interrupted");
        break;
      case "runtime.prompt-result":
        if (event.status === "error" && event.sessionSettled === false) this.pendingError = true;
        if (!this.options.deferSettlement) {
          if (event.status === "error" && event.sessionSettled !== false) this.finish("failed");
          else if (event.status === "aborted" && event.sessionSettled !== false) this.finish("stopped");
        }
        break;
    }
    if (!this.finished) { this.updateState(); this.schedule(); }
  }

  finish(outcome: StepOutcome): void {
    if (this.finished) return;
    this.finished = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    const actual = this.steps.finish(outcome);
    this.sendPending(outcome === "completed" && this.requests.size ? "unknown" : actual);
  }

  /** Await already reserved writes; never force unfinished steps into transport. */
  flush(): Promise<void> { return this.tail; }

  /** Wait only for the root process anchor (if any), not the entire detail backlog. */
  waitForAnchor(): Promise<void> {
    if (!this.hasProcess || this.anchorDone || this.failed || this.writeFailed) return Promise.resolve();
    return new Promise(resolve => { this.anchorResolvers.push(resolve); });
  }

  private resolveAnchor(): void {
    if (this.anchorDone) return;
    this.anchorDone = true;
    const resolvers = this.anchorResolvers;
    this.anchorResolvers = [];
    for (const resolve of resolvers) resolve();
  }

  private schedule(): void {
    if (this.timer || this.finished || this.failed) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.sendPending();
      // Empty windows must not disable later checks for long-running operations.
      this.schedule();
    }, completeStepBatchPolicy.intervalMs);
    this.timer.unref?.();
  }

  private updateState(): void {
    this.state(this.requests.size ? "waiting_user" : this.steps.activeTools ? "tool_calling"
      : this.steps.thinkingActive ? "thinking" : this.steps.responding ? "responding" : "waiting_model");
  }

  private state(state: ProcessState): void {
    if (this.failed || state === this.currentState) return;
    this.currentState = state;
    this.pendingState = state;
  }

  private sendPending(outcome?: StepOutcome): void {
    const pending = this.steps.takeCompleted();
    if (this.failed || (!pending.length && !outcome)) return;
    if (pending.length) this.hasProcess = true;
    if (!this.hasProcess) return;
    const batch = { operationId: randomUUID(), index: ++this.batchIndex, started: performance.now() };
    if (this.queued >= 256) {
      this.fail(batch, { step: "batch_queue", result: "queue_full" }, undefined);
      return;
    }
    let messages: ProcessRecord[];
    try {
      messages = [];
      if (!this.anchorQueued) {
        const anchorState = this.pendingState ?? this.currentState ?? "processing";
        messages.push(this.processMessage({ kind: "state", state: anchorState }));
        this.anchorQueued = true;
        this.lastSentState = anchorState;
        this.pendingState = undefined;
      }
      const stateRecord = !outcome && this.pendingState && this.pendingState !== this.lastSentState
        ? this.record({ kind: "state", state: this.pendingState }) : undefined;
      if (stateRecord) this.lastSentState = this.pendingState;
      this.pendingState = undefined;
      const encodedSteps = pending.map(step => this.encodeBatchStep(step));
      const turnEndRecord = outcome ? this.record({ kind: "turn_end", outcome }) : undefined;
      messages.push(...this.packBatches(stateRecord, encodedSteps, turnEndRecord));
    } catch (error) { this.fail(batch, { step: "batch_encode" }, error); return; }
    this.queued++;
    this.tail = this.tail.then(() => this.writeBatch(batch, messages)).finally(() => { this.queued--; });
  }

  private async writeBatch(batch: ProcessBatch, records: ProcessRecord[]): Promise<void> {
    if (this.writeFailed) { this.resolveAnchor(); return; }
    let write: SdkReplyWrite = { step: "parent_receipt" };
    let recordsWritten = 0;
    let record: ProcessRecord | undefined;
    try {
      const parentMessageId = await this.options.parent;
      if (!parentMessageId) write.result = "receipt_unavailable";
      for (const message of records) {
        record = message;
        if (parentMessageId) write = { step: "stream_write" };
        await this.options.streams.writeTerminal({ streamId: randomUUID(), feedId: this.options.feedId,
          parentMessageId, processThread: this.thread }, message.text, message.ext, write);
        recordsWritten++;
        if (!this.anchorDone) this.resolveAnchor();
      }
    } catch (error) {
      this.writeFailed = true;
      this.resolveAnchor();
      this.fail(batch, write, error, { batchRecords: records.length, recordsWritten,
        ...(record ? { recordIndex: recordsWritten + 1, processRecord: record.kind, recordBytes: Buffer.byteLength(record.text, "utf8") } : {}) });
    }
  }

  private encodeBatchStep(step: CompleteStep): SdkProcessBatchStep {
    const stepOutcome = step.outcome ?? "unknown";
    if (step.kind === "text") {
      return { index: step.index, outcome: stepOutcome, records: [], response: this.steps.response(step) };
    }
    const records: SdkProcessMessage[] = [];
    if (step.kind === "thinking") {
      for (const delta of chunks(step.text)) records.push(this.record({ kind: "thinking", part_id: step.id,
        part_index: step.index, response_id: step.response, delta }));
      records.push(this.record({ kind: "thinking_end", part_id: step.id, part_index: step.index, response_id: step.response }));
    } else if (step.kind === "tool") {
      const callId = sdkProcessToolId(this.options.turnId, step.callId);
      // Referenced source text is local to the destination runtime. The App
      // process timeline can show the tool outcome without copying the source.
      const localReference = step.name === "read_conversation_reference";
      const summary = localReference ? undefined : sdkToolSummary(step.name, step.args);
      records.push(this.record({ kind: "tool", tool_call_id: callId, phase: "start",
        ...(step.name && safeProcessId(step.name) ? { name: step.name } : {}), ...(summary ? { summary } : {}) }));
      if (!localReference) this.details(records, callId, "args", step.args);
      if (step.outcome === "completed" || step.outcome === "failed")
        records.push(this.record({ kind: "tool", tool_call_id: callId, phase: step.outcome === "failed" ? "error" : "end", ...(summary ? { summary } : {}) }));
      if (!localReference) this.details(records, callId, "output", step.output);
    }
    return { index: step.index, outcome: stepOutcome, records };
  }

  private packBatches(
    stateRecord: SdkProcessMessage | undefined,
    steps: readonly SdkProcessBatchStep[],
    turnEndRecord: SdkProcessMessage | undefined,
  ): ProcessRecord[] {
    const packets: ProcessRecord[] = [];
    let currentSteps: SdkProcessBatchStep[] = [];
    let currentRecords: SdkProcessMessage[] = stateRecord ? [stateRecord] : [];
    let recordCount = currentRecords.length;
    let charCount = currentRecords.length ? JSON.stringify(currentRecords[0]).length : 0;
    const flush = () => {
      if (!currentSteps.length && !currentRecords.length) return;
      packets.push({
        kind: "batch",
        text: encodeProcessBatch({
          version: 1, turn_id: this.options.turnId, run_ref: this.options.runRef,
          batch_id: randomUUID(), batch_index: ++this.wireBatchIndex,
          steps: currentSteps, records: currentRecords,
        }),
      });
      currentSteps = [];
      currentRecords = [];
      recordCount = 0;
      charCount = 0;
    };
    for (const step of steps) {
      const stepRecords = step.records.length + (step.response ? 1 : 0);
      const stepChars = JSON.stringify(step).length;
      if ((currentSteps.length || currentRecords.length) &&
          (currentSteps.length + 1 > MAX_BATCH_STEPS ||
            recordCount + stepRecords > MAX_BATCH_RECORDS ||
            charCount + stepChars > TARGET_BATCH_CHARS))
        flush();
      currentSteps.push(step);
      recordCount += stepRecords;
      charCount += stepChars;
    }
    if (turnEndRecord) {
      const endChars = JSON.stringify(turnEndRecord).length;
      if ((currentSteps.length || currentRecords.length) &&
          (recordCount + 1 > MAX_BATCH_RECORDS || charCount + endChars > TARGET_BATCH_CHARS))
        flush();
      currentRecords.push(turnEndRecord);
    }
    flush();
    return packets;
  }

  private details(records: SdkProcessMessage[], callId: string, field: "args" | "output", value?: string): void {
    const values = chunks(value ?? "");
    for (const [chunk_index, text] of values.entries()) records.push(this.record({ kind: "tool_detail",
      tool_call_id: callId, field, chunk_index, chunk_count: values.length, text }));
  }

  private processMessage(payload: Payload): ProcessRecord {
    return { kind: payload.kind, text: encodeProcessMessage(this.record(payload)) };
  }

  private record(payload: Payload): SdkProcessMessage {
    const seq = payload.kind === "tool_detail" ? this.seq : ++this.seq;
    return { version: 1, turn_id: this.options.turnId, run_ref: this.options.runRef,
      record_id: randomUUID(), seq, ...payload, ...(payload.kind === "turn_end" ? { last_seq: seq } : {}) } as SdkProcessMessage;
  }

  private fail(batch: ProcessBatch, write: SdkReplyWrite, error: unknown,
    progress?: Pick<NonNullable<ReplySyncFailureContext["attempt"]>, "batchRecords" | "recordsWritten" | "recordIndex" | "recordBytes" | "processRecord">): void {
    this.failed = true;
    this.resolveAnchor();
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.pendingState = undefined;
    const attempt = { ...describeReplyWrite(write, batch.started, error), ...progress, kind: "process" as const,
      batchIndex: batch.index, queuedBatches: this.queued };
    this.reportFailure("sync_process", { stage: "process_send", operationId: batch.operationId, error, attempt });
  }

  private reportFailure(reason: ReplySyncFailureReason, context?: ReplySyncFailureContext): void {
    try { this.options.failure(reason, context); } catch { /* Diagnostics cannot interrupt execution. */ }
  }
}

/** Preserve legacy field limits, only after the owning operation has closed. */
function chunks(value: string): string[] {
  const result: string[] = [];
  for (let offset = 0; offset < value.length;) {
    let end = Math.min(offset + 8000, value.length);
    if (end < value.length && /[\uD800-\uDBFF]/.test(value[end - 1]!)) end--;
    result.push(value.slice(offset, end));
    offset = end;
  }
  return result;
}
