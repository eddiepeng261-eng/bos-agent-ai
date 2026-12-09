import { randomUUID } from "node:crypto";
import type { Readable, Writable } from "node:stream";
import { isRecord, OMP_RPC_FRAME_LIMIT_BYTES, OMP_RPC_REASSEMBLED_LIMIT_BYTES, type OmpExtensionUiResponse, type OmpRpcCommand, type OmpServerFrame } from "../shared/omp-protocol.js";
import { observeOmpFrame, ompOriginContextSchema, type OmpFrameObservation, type OmpInputRef, type OmpOriginContext, type OmpNativeSource } from "../shared/omp-provenance.js";
import { rpcCommandName, type RpcCommandName, type RpcPhase, type RpcOutcome } from "../shared/omp-rpc-metadata.js";

type Pending = { command: string; resolve(value: unknown): void; reject(error: Error): void; timer?: NodeJS.Timeout; signal?: AbortSignal; abort?: () => void; startedAt: number; originContext?: Readonly<OmpOriginContext> };
type ChunkSequence = { id: string; count: number; length: number; next: number; received: number; chunks: Buffer[] };
/** Internal observer only: raw opaque IDs must be mapped before persistence. */
export type OmpRpcMetadata = Readonly<{
  commandId?: string; command: RpcCommandName; originContext?: Readonly<OmpOriginContext>;
  phase: RpcPhase; outcome: RpcOutcome; correlation: "matched" | "unknown" | "absent";
  durationMs?: number; inputSeq?: number;
}>;
export type OmpRpcRequestOptions = { signal?: AbortSignal; timeoutMs?: number; originContext?: OmpOriginContext };
type RpcClientOptions = { frameLimitBytes?: number; reassembledLimitBytes?: number; defaultTimeoutMs?: number; onMetadata?: (metadata: OmpRpcMetadata) => void; onObservation?: (observation: OmpFrameObservation) => void };
const RPC_CHUNK_PAYLOAD_BYTES = 256 * 1024;

function errorOf(value: unknown): Error { return value instanceof Error ? value : new Error(String(value)); }

/** The server explicitly rejected this command; distinct from transport loss. */
export class OmpRpcRejectedError extends Error {}

export class OmpRpcClient {
  private buffer = Buffer.alloc(0);
  private pendingChunks?: ChunkSequence;
  private readonly pending = new Map<string, Pending>();
  private readonly listeners = new Set<(frame: OmpServerFrame, input: OmpInputRef) => void>();
  private readonly failureListeners = new Set<(error: Error) => void>();
  private failure?: Error;
  private disposed = false;
  private protocolV2 = false;
  private frameLimit: number;
  private reassembledLimit: number;
  private inputSeq = 0;
  private readonly sources = new Map<string, OmpNativeSource>();

  constructor(private readonly stdout: Readable, private readonly stdin: Writable, private readonly options: RpcClientOptions = {}) {
    this.frameLimit = options.frameLimitBytes ?? OMP_RPC_FRAME_LIMIT_BYTES;
    this.reassembledLimit = options.reassembledLimitBytes ?? OMP_RPC_REASSEMBLED_LIMIT_BYTES;
    stdout.on("data", this.onData);
    stdout.once("end", this.onEnd);
    stdout.once("error", this.onStreamError);
    stdin.once("error", this.onStreamError);
  }

  private readonly onData = (chunk: Buffer | string): void => {
    try {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      this.buffer = Buffer.concat([this.buffer, bytes]);
      if (this.buffer.length > this.frameLimit && this.buffer.indexOf(0x0a) < 0) throw new Error("OMP RPC frame exceeds byte limit");
      for (;;) {
        const newline = this.buffer.indexOf(0x0a);
        if (newline < 0) break;
        const line = this.buffer.subarray(0, newline);
        this.buffer = this.buffer.subarray(newline + 1);
        if (line.length === 0) continue;
        if (line.length > this.frameLimit) throw new Error("OMP RPC frame exceeds byte limit");
        const text = new TextDecoder("utf-8", { fatal: true }).decode(line);
        const parsed: unknown = JSON.parse(text);
        const frame = this.acceptChunk(parsed);
        if (frame) this.dispatch(frame);
      }
      if (this.buffer.length > this.frameLimit) throw new Error("OMP RPC frame exceeds byte limit");
    } catch (error) { this.fail(errorOf(error), "protocol_failed"); }
  };

  private readonly onEnd = (): void => {
    if (this.buffer.length > 0) this.fail(new Error("OMP RPC stdout ended with an incomplete JSONL frame"), "protocol_failed");
    else if (this.pendingChunks) this.fail(new Error("OMP RPC stdout ended with an incomplete chunk sequence"), "protocol_failed");
    else this.fail(new Error("OMP RPC process closed stdout"));
  };
  private readonly onStreamError = (error: Error): void => this.fail(error);

  private acceptChunk(value: unknown): OmpServerFrame | undefined {
    if (!isRecord(value)) throw new Error("OMP RPC frame must be an object");
    if (value.type !== "rpc_chunk") {
      if (this.pendingChunks) throw new Error("OMP RPC chunk sequence was interrupted");
      if (typeof value.type !== "string") throw new Error("OMP RPC frame is missing type");
      return value as OmpServerFrame;
    }
    if (!this.protocolV2) throw new Error("OMP sent rpc_chunk before protocol v2 negotiation");
    const { chunkId, index, count, byteLength, data } = value;
    if (typeof chunkId !== "string" || chunkId.length === 0 || chunkId.length > 128 ||
      !Number.isSafeInteger(index) || !Number.isSafeInteger(count) || !Number.isSafeInteger(byteLength) ||
      (index as number) < 0 || (count as number) < 2 || (index as number) >= (count as number) ||
      (count as number) > Math.ceil(this.reassembledLimit / RPC_CHUNK_PAYLOAD_BYTES) ||
      (byteLength as number) <= this.frameLimit || (byteLength as number) > this.reassembledLimit ||
      typeof data !== "string" || data.length === 0 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data)) {
      throw new Error("OMP RPC chunk metadata is invalid");
    }
    const bytes = Buffer.from(data, "base64");
    if (bytes.toString("base64") !== data || bytes.length > RPC_CHUNK_PAYLOAD_BYTES) throw new Error("OMP RPC chunk payload is invalid or oversized");
    const numericCount = count as number;
    const numericLength = byteLength as number;
    if (!this.pendingChunks) {
      if (index !== 0) throw new Error("OMP RPC chunk sequence must start at index 0");
      this.pendingChunks = { id: chunkId, count: numericCount, length: numericLength, next: 0, received: 0, chunks: [] };
    }
    const sequence = this.pendingChunks as ChunkSequence;
    if (sequence.id !== chunkId || sequence.count !== count || sequence.length !== byteLength || sequence.next !== index) throw new Error("OMP RPC chunk sequence is interleaved or out of order");
    sequence.chunks.push(bytes);
    sequence.received += bytes.length;
    sequence.next++;
    if (sequence.received > sequence.length) throw new Error("OMP RPC chunks exceed declared reassembled length");
    if (sequence.next < sequence.count) return undefined;
    if (sequence.received !== sequence.length) throw new Error("OMP RPC chunk length does not match declaration");
    this.pendingChunks = undefined;
    const json = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(sequence.chunks, sequence.length));
    const frame: unknown = JSON.parse(json);
    if (!isRecord(frame) || typeof frame.type !== "string" || frame.type === "rpc_chunk") throw new Error("OMP RPC chunk payload is not a logical frame");
    return frame as OmpServerFrame;
  }

  private dispatch(frame: OmpServerFrame): void {
    let input: OmpInputRef = { inputSeq: ++this.inputSeq };
    try {
      const observation = observeOmpFrame(frame, input.inputSeq, this.sources);
      input = observation;
      this.options.onObservation?.(observation);
    } catch { /* Observations never enter the business failure channel. */ }
    if (frame.type === "response") {
      const request = typeof frame.id === "string" ? this.pending.get(frame.id) : undefined;
      if (request && typeof frame.id === "string") {
        if (frame.command !== request.command || typeof frame.success !== "boolean") {
          this.fail(new Error(`OMP RPC response is invalid for ${request.command}`), "protocol_failed");
          return;
        }
        this.clearPending(frame.id, request);
        if (frame.success === true) {
          this.observeRequest(frame.id, request, "response", "succeeded", input.inputSeq);
          request.resolve(frame.data);
        } else {
          const error = typeof frame.error === "string" ? frame.error : `OMP RPC ${String(frame.command)} failed`;
          this.observeRequest(frame.id, request, "response", "native_rejected", input.inputSeq);
          request.reject(new OmpRpcRejectedError(error));
        }
        return;
      }
      if (this.options.onMetadata) this.observeMetadata({
        ...(typeof frame.id === "string" ? { commandId: frame.id } : {}),
        command: typeof frame.command === "string" ? rpcCommandName(frame.command) : "other",
        phase: "response", outcome: "outcome_unknown", correlation: typeof frame.id === "string" ? "unknown" : "absent",
        inputSeq: input.inputSeq,
      });
    }
    for (const listener of this.listeners) listener(frame, input);
  }

  private clearPending(id: string, request: Pending): void {
    this.pending.delete(id);
    if (request.timer) clearTimeout(request.timer);
    if (request.signal && request.abort) request.signal.removeEventListener("abort", request.abort);
  }

  private observeMetadata(metadata: OmpRpcMetadata): void {
    try { this.options.onMetadata?.(metadata); }
    catch { /* Observers never change RPC behaviour. */ }
  }

  private observeRequest(commandId: string, request: Pending, phase: RpcPhase, outcome: RpcOutcome, inputSeq?: number): void {
    if (!this.options.onMetadata) return;
    this.observeMetadata({
      commandId, command: rpcCommandName(request.command), phase, outcome, correlation: "matched",
      ...(request.originContext ? { originContext: request.originContext } : {}),
      durationMs: Math.max(0, Date.now() - request.startedAt), ...(inputSeq !== undefined ? { inputSeq } : {}),
    });
  }

  request<T = unknown>(command: OmpRpcCommand, options: OmpRpcRequestOptions = {}): Promise<T> {
    const id = randomUUID();
    const parsedOrigin = options.originContext ? ompOriginContextSchema.safeParse(options.originContext) : undefined;
    const originContext = parsedOrigin?.success ? Object.freeze(parsedOrigin.data) : undefined;
    const startedAt = Date.now();
    const localReject = (error: Error, cancelled = false): Promise<T> => {
      if (this.options.onMetadata) this.observeMetadata({
        commandId: id, command: rpcCommandName(command.type), phase: cancelled ? "cancelled" : "local_rejected",
        outcome: "not_started", correlation: "matched", ...(originContext ? { originContext } : {}),
      });
      return Promise.reject(error);
    };
    if (this.disposed) return localReject(new Error("OMP RPC client is closed"));
    if (this.failure) return localReject(this.failure);
    if (command.type === "prompt" && !this.protocolV2) return localReject(new Error("OMP RPC protocol v2 is not negotiated"));
    if (options.signal?.aborted) return localReject(new Error("OMP RPC request aborted"), true);
    const wire = { ...command, id, ...(originContext ? { bosagentContext: { version: 1, ...originContext } } : {}) };
    let encoded: string;
    try { encoded = `${JSON.stringify(wire)}\n`; }
    catch (error) { return localReject(errorOf(error)); }
    if (Buffer.byteLength(encoded, "utf8") > this.frameLimit) return localReject(new Error("OMP RPC command exceeds the frame byte limit"));
    return new Promise<T>((resolve, reject) => {
      const pending: Pending = { command: command.type, resolve: value => resolve(value as T), reject, startedAt, ...(originContext ? { originContext } : {}) };
      if (options.signal) {
        pending.signal = options.signal;
        pending.abort = () => {
          if (this.pending.get(id) !== pending) return;
          this.clearPending(id, pending);
          this.observeRequest(id, pending, "cancelled", "outcome_unknown");
          reject(new Error("OMP RPC request aborted"));
          if (pending.command === "prompt" || pending.command === "abort_and_prompt") {
            void this.request({ type: "abort" }, { timeoutMs: 1000, ...(originContext ? { originContext } : {}) }).catch(() => undefined);
          }
        };
        options.signal.addEventListener("abort", pending.abort, { once: true });
      }
      const timeoutMs = options.timeoutMs ?? this.options.defaultTimeoutMs ?? 30_000;
      if (timeoutMs > 0) pending.timer = setTimeout(() => {
        this.clearPending(id, pending);
        this.observeRequest(id, pending, "timeout", "outcome_unknown");
        reject(new Error(`OMP RPC ${pending.command} timed out`));
      }, timeoutMs);
      this.pending.set(id, pending);
      this.observeRequest(id, pending, "accepted", "pending");
      // Dispatch is an attempted write, not evidence of native execution.
      this.observeRequest(id, pending, "dispatched", "pending");
      try {
        this.stdin.write(encoded, error => { if (error) this.fail(error); });
      } catch (error) { this.fail(errorOf(error)); }
    });
  }

  sendExtensionUiResponse(response: OmpExtensionUiResponse): Promise<void> {
    if (this.disposed) return Promise.reject(new Error("OMP RPC client is closed"));
    if (this.failure) return Promise.reject(this.failure);
    if (!this.protocolV2) return Promise.reject(new Error("OMP RPC protocol v2 is not negotiated"));
    const encoded = `${JSON.stringify(response)}\n`;
    if (Buffer.byteLength(encoded, "utf8") > this.frameLimit) return Promise.reject(new Error("OMP RPC UI response exceeds the frame byte limit"));
    return new Promise((resolve, reject) => {
      this.stdin.write(encoded, error => {
        if (error) { this.fail(error); reject(error); }
        else resolve();
      });
    });
  }

  async negotiateProtocolV2(timeoutMs?: number): Promise<void> {
    await this.request({ type: "negotiate_protocol", protocolVersion: 2 }, { timeoutMs });
    this.protocolV2 = true;
  }

  setFrameLimits(frameLimitBytes: number, reassembledLimitBytes: number): void {
    if (frameLimitBytes <= 0 || frameLimitBytes > OMP_RPC_FRAME_LIMIT_BYTES || reassembledLimitBytes < frameLimitBytes || reassembledLimitBytes > OMP_RPC_REASSEMBLED_LIMIT_BYTES) {
      throw new Error("invalid or unsupported OMP RPC negotiated limits");
    }
    this.frameLimit = frameLimitBytes;
    this.reassembledLimit = reassembledLimitBytes;
  }

  enableProtocolV2(frameLimitBytes: number, reassembledLimitBytes: number): void {
    this.setFrameLimits(frameLimitBytes, reassembledLimitBytes);
    this.protocolV2 = true;
  }

  onFrame(handler: (frame: OmpServerFrame, input: OmpInputRef) => void): () => void { this.listeners.add(handler); return () => this.listeners.delete(handler); }
  onceFailure(handler: (error: Error) => void): () => void {
    if (this.failure) { handler(this.failure); return () => undefined; }
    this.failureListeners.add(handler);
    return () => this.failureListeners.delete(handler);
  }
  dispose(reason = new Error("OMP RPC client disposed")): void {
    if (this.disposed) return;
    this.disposed = true;
    this.fail(reason, "cancelled");
    this.stdout.off("data", this.onData);
    this.stdout.off("end", this.onEnd);
    this.stdout.off("error", this.onStreamError);
    this.stdin.off("error", this.onStreamError);
    this.listeners.clear();
    this.failureListeners.clear();
    this.sources.clear();
  }
  private fail(error: Error, phase: "transport_lost" | "protocol_failed" | "cancelled" = "transport_lost"): void {
    if (this.failure) return;
    this.failure = error;
    if (phase !== "cancelled" && this.options.onMetadata) this.observeMetadata({ command: "other", phase, outcome: "outcome_unknown", correlation: "absent" });
    for (const [id, request] of this.pending) { this.clearPending(id, request); this.observeRequest(id, request, phase, "outcome_unknown"); request.reject(error); }
    for (const listener of this.failureListeners) listener(error);
  }
}
