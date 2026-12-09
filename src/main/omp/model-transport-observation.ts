import {
  transportErrorCodes, transportErrorNames,
  type ModelTransportDiagnostics,
} from "../../shared/model-transport-diagnostics.js";
import { captureDiagnosticErrorChain } from "../../shared/diagnostics-failure.js";
import { ChatCompletionStreamObservation } from "./chat-completion-observation.js";

/** Request-local counters; no per-chunk events, retained content or disk I/O. */
export class ModelTransportObservation {
  private readonly started = performance.now();
  private lastByte?: number;
  private maxChunkGap = 0;
  private writeBlockedTotal = 0;
  private writeBlockedMax = 0;
  private upstreamError?: unknown;
  private chatCompletion?: ChatCompletionStreamObservation;
  private fields: { -readonly [K in keyof ModelTransportDiagnostics]: ModelTransportDiagnostics[K] } = {
    stage: "admission", durationMs: 0, receivedBytes: 0, chunkCount: 0,
  };

  dispatch(): void { this.fields = { ...this.fields, stage: "dispatch" }; }

  headers(response: Pick<Response, "headers" | "status">, chatCompletions = false): void {
    const media = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
    this.fields = {
      ...this.fields, stage: "headers", headersMs: this.elapsed(), upstreamStatus: response.status,
      mediaType: media === "text/event-stream" ? "event_stream" : media === "application/json" ? "json" : "other",
    };
    if (chatCompletions && response.status === 200 && this.fields.mediaType === "event_stream")
      this.chatCompletion = new ChatCompletionStreamObservation();
  }

  inspectChunk(chunk: string): void { this.chatCompletion?.push(chunk); }

  received(bytes: number): void {
    if (bytes === 0) return;
    const now = performance.now();
    if (this.lastByte !== undefined) this.maxChunkGap = Math.max(this.maxChunkGap, now - this.lastByte);
    this.lastByte = now;
    // Mutate only request-local counters; do not allocate a snapshot per delta.
    this.fields.stage = "body";
    this.fields.firstByteMs ??= this.elapsed();
    this.fields.receivedBytes += bytes;
    this.fields.chunkCount++;
  }

  /** Downstream backpressure window: separates a stalled reader from a silent upstream. */
  writeBlocked(ms: number): void {
    this.writeBlockedTotal += Math.max(0, ms);
    this.writeBlockedMax = Math.max(this.writeBlockedMax, ms);
  }

  sourceFailed(error: unknown): void { this.upstreamError = error; }

  end(termination: ModelTransportDiagnostics["termination"], error?: unknown): void {
    this.fields = { ...this.fields, termination };
    if (this.chatCompletion) {
      this.fields.chatCompletion = this.chatCompletion.finish(termination === "completed");
      this.chatCompletion = undefined;
    }
    // Preserve the upstream cause before pipeline destruction creates secondary errors.
    const original = this.upstreamError ?? error;
    this.fields = { ...this.fields, errorChain: [...captureDiagnosticErrorChain(original)] };
    try {
      if (!original || typeof original !== "object") return;
      const e = original as { name?: unknown; code?: unknown; cause?: unknown };
      this.capture(e, "errorName", "errorCode");
      if (e.cause && typeof e.cause === "object") this.capture(e.cause, "causeName", "causeCode");
    } catch { /* Hostile getters and diagnostic failures cannot affect forwarding. */ }
  }

  private capture(error: object, nameKey: "errorName" | "causeName", codeKey: "errorCode" | "causeCode"): void {
    const { name, code } = error as { name?: unknown; code?: unknown };
    const safeName = transportErrorNames.find((entry) => entry === name);
    const safeCode = transportErrorCodes.find((entry) => entry === code);
    this.fields = { ...this.fields, ...(safeName ? { [nameKey]: safeName } : {}), ...(safeCode ? { [codeKey]: safeCode } : {}) };
  }

  private elapsed(): number { return Math.max(0, Math.floor(performance.now() - this.started)); }

  snapshot(): ModelTransportDiagnostics {
    return {
      ...this.fields, durationMs: this.elapsed(),
      ...(this.lastByte !== undefined ? { lastByteAgoMs: Math.max(0, Math.floor(performance.now() - this.lastByte)) } : {}),
      ...(this.fields.firstByteMs !== undefined ? {
        maxChunkGapMs: Math.floor(this.maxChunkGap),
        writeBlockedMs: Math.floor(this.writeBlockedTotal),
        writeBlockedMaxMs: Math.floor(this.writeBlockedMax),
      } : {}),
    };
  }
}
