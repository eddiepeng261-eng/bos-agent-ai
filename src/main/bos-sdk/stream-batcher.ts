import { Buffer } from "node:buffer";
import type { SdkReplyWrite } from "./reply-sync-diagnostics";

/** Main-only reply transaction; never serialized into SDK text or ext. */
export type SdkProcessThread = Readonly<{ scope?: number }>;

export type SdkStreamBatch = Readonly<{
  streamId: string;
  feedId: string;
  parentMessageId: string;
  delta: string;
  /** True only for the terminal batch; omitted legacy callers are nonterminal. */
  streamFinished?: boolean;
  processThread?: SdkProcessThread;
  /** SDK message metadata is never serialized into the visible delta. */
  ext?: Readonly<Record<string, unknown>>;
}>;

export type SdkStreamRegistration = Readonly<{
  /** Unique identity for this generated response; do not reuse it for another. */
  streamId: string;
  /** SDK Feed that owns the primary message and all streamed child messages. */
  feedId: string;
  /** Existing SDK message; each text batch is sent as its child. */
  parentMessageId: string;
  processThread?: SdkProcessThread;
  assertActive?(): void;
  ext?: Readonly<Record<string, unknown>>;
}>;

export type SdkStreamBatcherOptions = Readonly<{
  /** Maximum wait for sendable text, excluding the reserved final code point. */
  intervalMs?: number;
  /** Target byte size; a batch flushes as soon as it reaches this size. */
  maxBatchBytes?: number;
  /** Calls the SDK text-send API for nonempty text batches, including the final one. */
  writeBatch: (batch: SdkStreamBatch, assertActive?: () => void) => void | Promise<void>;
  processScope?: () => number;
  onDispose?: () => void;
  /** Send failures are observable; the stream is blocked instead of retrying. */
  onError?: (streamId: string, error: unknown) => void;
}>;

type StreamState = {
  feedId: string;
  parentMessageId: string;
  pending: string;
  pendingBytes: number;
  failedBatch?: { batch: SdkStreamBatch; error: unknown };
  timer?: ReturnType<typeof setTimeout>;
  inFlight?: Promise<void>;
  flushRequested: boolean;
  completing: boolean;
  processThread?: SdkProcessThread;
  assertActive?(): void;
  replyWrite?: SdkReplyWrite;
  ext?: Readonly<Record<string, unknown>>;
  batchIndex: number;
};

// Keep diagnostic state off the transport batch and its serialized form.
const replyWrites = new WeakMap<SdkStreamBatch, SdkReplyWrite>();
export function sdkReplyWrite(batch: SdkStreamBatch): SdkReplyWrite | undefined {
  return replyWrites.get(batch);
}

const DEFAULT_INTERVAL_MS = 5000;
const DEFAULT_MAX_BATCH_BYTES = 8 * 1024;

/**
 * Main-process owner of the outbound stream buffer. Each nonempty text batch is
 * offered once to the ordinary SDK text-send API. That API creates a new
 * message per call, so ambiguous failures must never be retried here.
 */
export class SdkStreamBatcher {
  private readonly streams = new Map<string, StreamState>();
  private readonly intervalMs: number;
  private readonly maxBatchBytes: number;
  private closing = false;
  private disposed = false;

  constructor(private readonly options: SdkStreamBatcherOptions) {
    this.intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
    this.maxBatchBytes = options.maxBatchBytes ?? DEFAULT_MAX_BATCH_BYTES;
    if (!Number.isFinite(this.intervalMs) || this.intervalMs <= 0)
      throw new Error("Stream batch interval must be a positive number");
    if (!Number.isSafeInteger(this.maxBatchBytes) || this.maxBatchBytes <= 0)
      throw new Error("Stream batch size must be a positive integer");
  }

  bindingScope(): number | undefined { return this.options.processScope?.(); }

  createProcessThread(): SdkProcessThread { return { scope: this.bindingScope() }; }

  registerStream(registration: SdkStreamRegistration): void {
    if (this.disposed || this.closing)
      throw new Error("SDK stream batcher is stopping");
    const { streamId, feedId, parentMessageId } = registration;
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(streamId))
      throw new Error("Stream ID must use letters, digits, _ or - (max 128)");
    if (!feedId.trim()) throw new Error("Feed ID is required");
    if (!parentMessageId.trim())
      throw new Error("Parent message ID is required");
    const current = this.streams.get(streamId);
    if (current) {
      if (
        current.feedId !== feedId ||
        current.parentMessageId !== parentMessageId
      )
        throw new Error("Stream is already registered with different metadata");
      return;
    }
    this.streams.set(streamId, {
      feedId,
      parentMessageId,
      pending: "",
      pendingBytes: 0,
      flushRequested: false,
      completing: false,
      ext: registration.ext,
      processThread: registration.processThread,
      assertActive: registration.assertActive,
      batchIndex: 0,
    });
  }

  append(streamId: string, delta: string): void {
    if (this.disposed || this.closing)
      throw new Error("SDK stream batcher is stopping");
    if (!streamId.trim()) throw new Error("Stream ID is required");
    if (typeof delta !== "string") throw new Error("Stream delta must be text");
    if (delta.length === 0) return;

    const state = this.streams.get(streamId);
    if (!state) throw new Error("Stream must be registered before append");
    if (state.completing) throw new Error("Stream is completing");
    if (state.failedBatch)
      throw new Error("Stream is blocked after a failed send");
    state.pending += delta;
    state.pendingBytes += Buffer.byteLength(delta, "utf8");
    if (state.pendingBytes >= this.maxBatchBytes) {
      this.requestFlush(streamId, state);
    } else {
      this.scheduleFlush(streamId, state);
    }
  }

  /** Flushes pending text once; a failed ordinary send is never retried. */
  async flush(streamId: string): Promise<void> {
    const state = this.streams.get(streamId);
    if (!state) return;
    this.clearTimer(state);
    if (state.failedBatch) throw state.failedBatch.error;

    if (state.inFlight) {
      state.flushRequested = true;
      const active = state.inFlight;
      try {
        await active;
      } catch (error) {
        state.flushRequested = false;
        throw error;
      }
      if (state.inFlight === active) state.inFlight = undefined;
      state.flushRequested = false;
      if (state.failedBatch || state.inFlight || state.pendingBytes > 0)
        await this.flush(streamId);
      return;
    }

    const sendLength = this.sendableLength(state);
    if (sendLength === 0) return;
    const response = state.ext?.bosagent_response;
    const ext = response && typeof response === "object" && !Array.isArray(response)
      ? { ...state.ext, bosagent_response: { ...response, batch_index: ++state.batchIndex } }
      : state.ext;
    const batch = {
      streamId,
      feedId: state.feedId,
      parentMessageId: state.parentMessageId,
      delta: state.pending.slice(0, sendLength),
      streamFinished: state.completing,
      ...(ext ? { ext } : {}),
      ...(state.processThread ? { processThread: state.processThread } : {}),
    };
    if (state.replyWrite) replyWrites.set(batch, state.replyWrite);
    state.pending = state.pending.slice(sendLength);
    state.pendingBytes = Buffer.byteLength(state.pending, "utf8");

    const write = Promise.resolve().then(() => {
      state.assertActive?.();
      return this.options.writeBatch(batch, state.assertActive);
    });
    state.inFlight = write.then(
      () => undefined,
      (error: unknown) => {
        // The ordinary text API creates a fresh message per call. Retain the
        // uncertain batch for this stream's lifetime, but never submit it again.
        state.failedBatch = { batch, error };
        this.reportError(streamId, error);
        throw error;
      },
    );
    const inFlight = state.inFlight;
    try {
      await inFlight;
    } finally {
      if (state.inFlight === inFlight) state.inFlight = undefined;
    }

    if (state.flushRequested) {
      state.flushRequested = false;
      await this.flush(streamId);
    } else if (state.pendingBytes > 0) {
      if (state.pendingBytes >= this.maxBatchBytes)
        this.requestFlush(streamId, state);
      else this.scheduleFlush(streamId, state);
    }
  }

  /** Sends the reserved real text as the final batch; never emits an empty message. */
  async completeStream(streamId: string): Promise<void> {
    const state = this.streams.get(streamId);
    if (!state) return;
    state.completing = true;
    await this.flush(streamId);
    if (state.failedBatch || state.pendingBytes > 0 || state.inFlight)
      throw new Error("Cannot complete a stream with pending batches");
    this.clearTimer(state);
    this.streams.delete(streamId);
  }

  /** A control record must remain one SDK message even above the text threshold. */
  async writeTerminal(
    registration: SdkStreamRegistration,
    text: string,
    ext?: Readonly<Record<string, unknown>>,
    replyWrite?: SdkReplyWrite,
  ): Promise<void> {
    if (!text) throw new Error("Terminal message must not be empty");
    if (this.streams.has(registration.streamId))
      throw new Error("Terminal stream already exists");
    this.registerStream(registration);
    const state = this.streams.get(registration.streamId)!;
    state.ext = ext;
    state.replyWrite = replyWrite;
    state.pending = text;
    state.pendingBytes = Buffer.byteLength(text, "utf8");
    await this.completeStream(registration.streamId);
  }

  /** Offers each remaining stream batch once before the SDK binding is released. */
  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.closing = true;
    for (const state of this.streams.values()) this.clearTimer(state);
    try {
      await Promise.allSettled(
        [...this.streams.keys()].map((streamId) => this.flush(streamId)),
      );
      this.streams.clear();
      this.disposed = true;
      this.options.onDispose?.();
    } finally {
      // A failed ordinary send must not be repeated on a second disposal attempt.
      if (!this.disposed) this.closing = false;
    }
  }

  private sendableLength(state: StreamState): number {
    const length = state.pending.length;
    if (state.completing || this.closing || length === 0) return length;
    // Keep one actual Unicode code point until message_end. Already sent calls
    // cannot be changed to terminal later, and an empty SDK message is invalid.
    const last = state.pending.charCodeAt(length - 1);
    const previous = state.pending.charCodeAt(length - 2);
    const tailLength =
      last >= 0xdc00 &&
      last <= 0xdfff &&
      previous >= 0xd800 &&
      previous <= 0xdbff
        ? 2
        : 1;
    return length - tailLength;
  }

  private scheduleFlush(streamId: string, state: StreamState): void {
    if (state.timer || this.sendableLength(state) === 0) return;
    state.timer = setTimeout(() => {
      state.timer = undefined;
      this.requestFlush(streamId, state);
    }, this.intervalMs);
  }

  private requestFlush(streamId: string, state: StreamState): void {
    if (state.inFlight) {
      state.flushRequested = true;
      return;
    }
    void this.flush(streamId).catch(() => undefined);
  }

  private reportError(streamId: string, error: unknown): void {
    try {
      this.options.onError?.(streamId, error);
    } catch {
      // Error observation must not replace the failed stream state.
    }
  }

  private clearTimer(state: StreamState): void {
    if (state.timer) clearTimeout(state.timer);
    state.timer = undefined;
  }
}
