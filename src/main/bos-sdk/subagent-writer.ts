import { createHash, randomUUID } from "node:crypto";
import { encodeSubagentTiming } from "../../shared/sdk-subagent-timing";
import { encodeSubagentMessage, type SdkSubagentMessage } from "../../shared/sdk-subagent-message";
import { SubagentBudgetPool, type SubagentBudget } from "./subagent-budget";
import { subagentDelegationDescription } from "../../shared/subagent-delegation";

type Comment = Exclude<SdkSubagentMessage, {kind: "entry" | "round_begin" | "turn_end"}>;
type Payload<T = Comment> = T extends Comment ? Omit<T, "version" | "agent_ref" | "round_id" | "record_id" | "run_ref" | "seq"> : never;
export type SubagentEnrichment = Exclude<Payload, {kind: "state"}>;
type Pending = Readonly<{recordId: string; seq: number; kind: string; digest: string}>;
export type SubagentReceiptRequest = Readonly<{feedId: string; agentRef: string; roundId: string; runRef: string;
  entryRecordId: string; entryDigest: string; senderId: string; firstSeq: number}>;
export type SubagentReceiptResult = Readonly<{evidence: readonly Pick<Pending, "recordId" | "seq" | "digest">[]; detailFeedId?: string}>;
export type SubagentWriteSnapshot = Readonly<{
  state: "entry_sending" | "entry_accepted" | "streaming" | "sealing";
  senderId: string; entryDigest: string; maxSeq: number; confirmedSeq: number; inFlight: readonly Pending[];
  sealRevision: number; sealRecordId?: string; captureComplete: boolean;
  incompleteReason?: "buffer_overflow" | "source_identity_missing" | "source_boundary_unknown" | "detail_truncated";
}>;
type Context = Readonly<{
  feedId: string; agentRef: string; roundId: string; entryRecordId: string; runRef: string;
  rootTaskRef: string; title: string; objective: string; role: string; agentName?: string; titleIsFallback?: true;
}>;
type Dependencies = Readonly<{
  reserve(snapshot: SubagentWriteSnapshot): Promise<void>;
  sender(agentRef: string): Promise<string>;
  send(input: {feedId: string; detailFeedId?: string; senderId: string; threadBegin: boolean; text: string}): Promise<void>;
  readReceipts?(input: SubagentReceiptRequest): Promise<SubagentReceiptResult>;
  current(): boolean;
  failure(): void;
  changed?(): void;
}>;

/** One execution round; callbacks persist metadata only, never message bodies. */
export class SdkSubagentWriter {
  private tail = Promise.resolve();
  private started = false;
  private failed = false;
  private queued = 0;
  private bytes = 0;
  private sequence = 0;
  private confirmedSeq = 0;
  private inFlight: Pending[] = [];
  private senderId = "";
  private detailFeedId?: string;
  private entryDigest = "";
  private receipt?: Promise<SubagentReceiptResult | undefined>;
  private receiptWanted = false;
  private stage: SubagentWriteSnapshot["state"] = "entry_sending";
  private incomplete?: "buffer_overflow" | "source_identity_missing" | "source_boundary_unknown" | "detail_truncated";
  private overflowed = false;
  private closed = false;
  private outcome?: "completed" | "stopped" | "failed" | "interrupted" | "unknown";
  private elapsedMs?: number;
  private sealRevision = 0;
  private sealRecordId?: string;
  private reservedSealRevision = 0;
  private reservedSealRecordId?: string;

  constructor(private readonly dependencies: Dependencies, private readonly context: Context,
    readonly budget: SubagentBudget = new SubagentBudgetPool().account()) {}

  private current(): boolean {
    if (this.failed) return false;
    if (this.dependencies.current()) return true;
    this.failed = true;
    return false;
  }

  private enqueue(task: () => Promise<void>, size: number, terminal = false): boolean {
    if (this.failed) return false;
    if (!terminal && (this.queued >= 256 || this.bytes + size > 2 * 1024 * 1024 || !this.budget.change(size, 1))) {
      this.markIncomplete("buffer_overflow");
      return false;
    }
    this.queued++; this.bytes += size;
    this.tail = this.tail.then(async () => {
      if (this.current()) await task();
    }).catch(() => {
      this.failed = true;
      try { this.dependencies.failure(); } catch { /* diagnostics cannot interrupt execution */ }
    }).finally(() => { this.queued--; this.bytes -= size; if (!terminal) this.budget.change(-size, -1); });
    return true;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.enqueue(async () => {
      const c = this.context;
      const sender = await this.dependencies.sender(c.agentRef);
      if (!this.current()) return;
      if (!/^[1-9]\d{0,63}$/.test(sender) || sender === "10000") throw new Error("Invalid child sender");
      this.senderId = sender;
      const description = {title: c.title, role: c.role, ...subagentDelegationDescription(c),
        ...(c.agentName ? {agentName: c.agentName} : {})};
      const entry = encodeSubagentMessage({version: 1, kind: "entry", agent_ref: c.agentRef, round_id: c.roundId,
        record_id: c.entryRecordId, run_ref: c.runRef, root_task_ref: c.rootTaskRef,
        ...description});
      this.entryDigest = createHash("sha256").update(entry).digest("hex");
      await this.persist("entry_sending");
      if (!this.current()) return;
      await this.dependencies.send({feedId: c.feedId, senderId: sender, threadBegin: true, text: entry});
      if (!this.current()) return;
      await this.persist("entry_accepted");
      this.notifyChanged();
      await this.write({kind: "round_begin", root_task_ref: c.rootTaskRef, ...description});
    }, 0, true);
  }

  append(payload: Payload): boolean {
    if (!this.started || this.closed || this.overflowed) return false;
    const size = Buffer.byteLength(JSON.stringify(payload));
    return this.enqueue(() => this.write(payload), size);
  }

  appendBatch(payloads: readonly Payload[]): boolean {
    if (!this.started || this.closed || this.overflowed) return false;
    if (!payloads.length) return true;
    return this.enqueue(async () => {
      for (let start = 0; start < payloads.length && this.current(); start += 16) {
        await this.writeBatch(payloads.slice(start, start + 16));
      }
    }, Buffer.byteLength(JSON.stringify(payloads)));
  }

  markIncomplete(reason: NonNullable<SdkSubagentWriter["incomplete"]>): void {
    if (reason === "buffer_overflow") this.overflowed = true;
    this.incomplete ??= reason;
  }

  /** Only a validated Thread-to-Feed resolution may set this internal hint. */
  setDetailFeedId(feedId: string): void {
    if (!/^[1-9]\d{0,63}$/.test(feedId)) throw new Error("Invalid child detail Feed");
    if (this.current()) this.detailFeedId = feedId;
  }

  finish(outcome: "completed" | "stopped" | "failed" | "interrupted" | "unknown", elapsedMs?: number): void {
    if (!this.started || this.closed) return;
    this.closed = true;
    this.outcome = outcome;
    if (elapsedMs !== undefined && Number.isSafeInteger(elapsedMs) && elapsedMs >= 0 && elapsedMs <= 2_147_483_647)
      this.elapsedMs = elapsedMs;
    this.enqueue(() => this.write({kind: "turn_end", outcome, seal_revision: 1}), 0, true);
  }

  /** Only the execution owner may supply a trusted late addition for the same outcome. */
  enrich(payloads: readonly SubagentEnrichment[]): boolean {
    if (!this.closed || !this.outcome || this.failed || this.overflowed || payloads.length === 0 || payloads.length > 255) return false;
    const size = Buffer.byteLength(JSON.stringify(payloads));
    return this.enqueue(async () => {
      for (const payload of payloads) await this.write(payload);
      if (!this.sealRecordId || !this.outcome) throw new Error("Previous child seal unavailable");
      await this.write({kind: "turn_end", outcome: this.outcome, seal_revision: this.sealRevision + 1,
        supersedes_record_id: this.sealRecordId});
    }, size);
  }

  /** Evidence must come from independently verified SDK rows in this round. */
  confirm(evidence: readonly Pick<Pending, "recordId" | "seq" | "digest">[]): boolean {
    const matches = () => evidence.length > 0 && evidence.length <= this.inFlight.length && evidence.every((value, index) => {
      const pending = this.inFlight[index];
      return pending?.recordId === value.recordId && pending.seq === value.seq && pending.digest === value.digest;
    });
    if (this.failed || !matches()) return false;
    return this.enqueue(async () => {
      if (!matches()) return;
      this.confirmedSeq = evidence[evidence.length - 1]!.seq;
      this.inFlight.splice(0, evidence.length);
      await this.persist(this.stage);
    }, 0, true);
  }

  confirmAvailable(evidence: readonly Pick<Pending, "recordId" | "seq" | "digest">[]): boolean {
    const bySeq = new Map(evidence.map(value => [value.seq, value]));
    const matched: Pick<Pending, "recordId" | "seq" | "digest">[] = [];
    for (const pending of this.inFlight) {
      const value = bySeq.get(pending.seq);
      if (!value || value.recordId !== pending.recordId || value.digest !== pending.digest) break;
      matched.push(value);
    }
    return matched.length > 0 && this.confirm(matched);
  }

  private async write(payload: Payload | {kind: "round_begin"; root_task_ref: string; title: string; objective: string; role: string} |
    {kind: "turn_end"; outcome: "completed" | "stopped" | "failed" | "interrupted" | "unknown"; seal_revision: number; supersedes_record_id?: string}): Promise<void> {
    if (!this.current()) return;
    const limit = payload.kind === "turn_end" ? 256 : 255;
    if (this.inFlight.length >= limit && this.receipt) await this.applyReceipt(this.receipt);
    if (!this.current()) return;
    if (this.inFlight.length >= limit) {
      this.markIncomplete("buffer_overflow");
      return;
    }
    const c = this.context, seq = this.sequence + 1, recordId = randomUUID();
    const record = {...payload, ...(payload.kind === "turn_end" ? {last_seq: seq, capture_complete: !this.incomplete,
      ...(this.incomplete ? {incomplete_reason: this.incomplete} : {})} : {}), version: 1, agent_ref: c.agentRef, round_id: c.roundId,
      record_id: recordId, run_ref: c.runRef, seq};
    const text = encodeSubagentMessage(record as SdkSubagentMessage);
    this.sequence = seq;
    this.inFlight.push({recordId, seq, kind: payload.kind, digest: createHash("sha256").update(text).digest("hex")});
    if (payload.kind === "turn_end") { this.reservedSealRevision = payload.seal_revision; this.reservedSealRecordId = recordId; }
    await this.persist(payload.kind === "turn_end" || this.stage === "sealing" ? "sealing" : "streaming");
    if (!this.current()) return;
    await this.dependencies.send({feedId: c.feedId, ...(this.detailFeedId ? {detailFeedId: this.detailFeedId} : {}),
      senderId: this.senderId, threadBegin: false, text});
    if (payload.kind === "round_begin" && this.current()) this.notifyChanged();
    if (payload.kind === "turn_end" && this.current()) {
      this.sealRecordId = recordId;
      this.sealRevision = payload.seal_revision;
      try {
        if (this.elapsedMs !== undefined) {
          const timing = encodeSubagentTiming({version: 1, kind: "timing", agent_ref: c.agentRef,
            round_id: c.roundId, run_ref: c.runRef, record_id: randomUUID(), seal_record_id: recordId,
            elapsed_ms: this.elapsedMs});
          await this.dependencies.send({feedId: c.feedId, ...(this.detailFeedId ? {detailFeedId: this.detailFeedId} : {}),
            senderId: this.senderId, threadBegin: false, text: timing});
        }
      } finally {
        // The seal is already accepted even if the optional timing write fails.
        this.notifyChanged();
      }
    }
    if (seq % 16 === 0 || payload.kind === "turn_end") this.requestReceipt();
  }

  /** Reserve the stable identities before handing any member of this batch to SDK. */
  private async writeBatch(payloads: readonly Payload[]): Promise<void> {
    if (this.inFlight.length + payloads.length > 255 && this.receipt)
      await this.applyReceipt(this.receipt);
    if (!this.current()) return;
    const admitted = payloads.slice(0, 255 - this.inFlight.length);
    if (admitted.length < payloads.length) this.markIncomplete("buffer_overflow");
    if (!admitted.length) return;
    const c = this.context, previous = this.sequence;
    const records = admitted.map((payload, index) => {
      const seq = previous + index + 1, recordId = randomUUID();
      const text = encodeSubagentMessage({...payload, version: 1, agent_ref: c.agentRef,
        round_id: c.roundId, run_ref: c.runRef, seq, record_id: recordId});
      return {text, pending: {recordId, seq, kind: payload.kind, digest: createHash("sha256").update(text).digest("hex")}};
    });
    this.sequence += records.length;
    this.inFlight.push(...records.map(record => record.pending));
    await this.persist("streaming");
    for (const {text} of records) {
      if (!this.current()) return;
      await this.dependencies.send({feedId: c.feedId, ...(this.detailFeedId ? {detailFeedId: this.detailFeedId} : {}),
        senderId: this.senderId, threadBegin: false, text});
    }
    if (Math.floor(previous / 16) !== Math.floor(this.sequence / 16)) this.requestReceipt();
  }

  private notifyChanged(): void {
    try { this.dependencies.changed?.(); } catch { /* observation cannot interrupt persistence */ }
  }

  private requestReceipt(): void {
    if (!this.dependencies.readReceipts || !this.current() || !this.inFlight.length) return;
    if (this.receipt) { this.receiptWanted = true; return; }
    const receipt = Promise.resolve().then(() => this.dependencies.readReceipts!({
      ...this.context, senderId: this.senderId, entryDigest: this.entryDigest, firstSeq: this.inFlight[0]!.seq,
    })).catch(() => {
      try { this.dependencies.failure(); } catch { /* diagnostics are isolated */ }
      return undefined;
    });
    this.receipt = receipt;
    void receipt.then(() => { this.enqueue(() => this.applyReceipt(receipt), 0, true); });
  }

  private async applyReceipt(receipt: Promise<SubagentReceiptResult | undefined>): Promise<void> {
    const result = await receipt;
    if (this.receipt !== receipt) return;
    this.receipt = undefined;
    if (!this.current()) return;
    if (result?.detailFeedId) this.setDetailFeedId(result.detailFeedId);
    const bySeq = new Map(result?.evidence.map(item => [item.seq, item]));
    let count = 0;
    for (const pending of this.inFlight) {
      const found = bySeq.get(pending.seq);
      if (!found || found.recordId !== pending.recordId || found.digest !== pending.digest) break;
      count++;
    }
    if (count) {
      const sealed = this.inFlight.slice(0, count).some(record => record.kind === "turn_end");
      this.confirmedSeq = this.inFlight[count - 1]!.seq;
      this.inFlight.splice(0, count);
      await this.persist(this.stage);
      if (sealed && this.current()) this.notifyChanged();
    }
    const wanted = this.receiptWanted;
    this.receiptWanted = false;
    if (wanted) this.requestReceipt();
  }

  private async persist(state: SubagentWriteSnapshot["state"]): Promise<void> {
    await this.dependencies.reserve({state, senderId: this.senderId, entryDigest: this.entryDigest, maxSeq: this.sequence,
      confirmedSeq: this.confirmedSeq, inFlight: [...this.inFlight], sealRevision: this.reservedSealRevision,
      ...(this.reservedSealRecordId ? {sealRecordId: this.reservedSealRecordId} : {}), captureComplete: !this.incomplete,
      ...(this.incomplete ? {incompleteReason: this.incomplete} : {})});
    this.stage = state;
  }

  async drain(): Promise<void> {
    while (true) {
      const tail = this.tail;
      await tail;
      if (this.failed) return;
      if (this.receipt) await this.receipt;
      else if (this.tail === tail) return;
    }
  }
}
