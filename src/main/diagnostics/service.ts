import { Worker } from 'node:worker_threads';
import { DiagnosticsError, isDiagnosticsId } from '../../shared/diagnostics';
import { DiagnosticsRecorder } from './recorder';
import type { WriterRequest, WriterResponse } from './writer-worker';

export interface DiagnosticsServiceOptions {
  readonly root: string;
  /** Supply the packaged, separately bundled writer-worker.js, not a source .ts URL. */
  readonly workerUrl: URL;
  readonly appBootId: string;
  readonly buildRef: string;
  readonly runtimeRef: string;
}
export interface DiagnosticsCloseResult {
  readonly status: 'closed' | 'partial';
  readonly writtenWatermark: number;
  readonly failure?: DiagnosticsError['code'];
}
interface ControlWaiter { readonly resolve: () => void; readonly reject: (error: Error) => void }

/** Independent candidate: does not intercept console, RPC, OMP persistence or legacy trace. */
export class DiagnosticsService {
  readonly recorder: DiagnosticsRecorder;
  private worker?: Worker;
  private readonly controls = new Map<number, ControlWaiter>();
  private requestSequence = 0;
  private recovered = false;
  private closing = false;
  private closingResult?: Promise<DiagnosticsCloseResult>;
  private failure?: DiagnosticsError['code'];
  private watermark = 0;
  private readyState = Promise.withResolvers<void>();
  constructor(private readonly options: DiagnosticsServiceOptions) {
    this.recorder = new DiagnosticsRecorder({ ...options,
      send: (batch) => {
        if (!this.worker) throw new DiagnosticsError('writer_unavailable');
        this.worker.postMessage({ type: 'append', ...batch } satisfies WriterRequest);
      } });
    this.start();
  }
  private start(): void {
    // Attach before constructing Worker: synchronous constructor failure must not leak rejection.
    void this.readyState.promise.catch(() => {});
    let worker: Worker;
    try {
      worker = new Worker(this.options.workerUrl, { workerData: { root: this.options.root, appBootId: this.options.appBootId } });
    } catch { this.fail('writer_unavailable'); return; }
    this.worker = worker;
    worker.on('message', (response: WriterResponse) => {
      if (worker !== this.worker) return;
      if (response.type === 'ready') { this.recorder.setReady(); this.readyState.resolve(); }
      else if (response.type === 'ack') {
        this.watermark = Math.max(this.watermark, response.watermark);
        this.recorder.acknowledge(response.batchId);
      } else if (response.type === 'failed') this.fail(response.code);
      else if (response.type === 'closed' || response.type === 'cleared') {
        this.controls.get(response.requestId)?.resolve(); this.controls.delete(response.requestId);
      }
    });
    worker.on('error', () => { if (worker === this.worker) this.fail('writer_unavailable'); });
    worker.on('exit', () => {
      if (worker === this.worker && !this.closing) this.fail(this.failure ?? 'writer_unavailable');
    });
  }
  private fail(code: DiagnosticsError['code']): void {
    this.failure = code; this.recorder.markUnavailable();
    this.readyState.reject(new DiagnosticsError(code));
    for (const waiter of this.controls.values()) waiter.reject(new DiagnosticsError(code));
    this.controls.clear();
  }
  ready(): Promise<void> { return this.readyState.promise; }
  get health() { return { ...this.recorder.health, failure: this.failure, writtenWatermark: this.watermark }; }
  /** Explicit, at most once. Only process loss is recoverable; never retry conflicts/corruption. */
  async recover(): Promise<void> {
    if (this.closing || this.recovered || this.failure !== 'writer_unavailable') throw new DiagnosticsError(this.failure ?? 'writer_unavailable');
    this.recovered = true;
    await this.worker?.terminate();
    this.recorder.replayUnconfirmed(); this.failure = undefined;
    this.readyState = Promise.withResolvers<void>(); this.start();
    await this.ready();
  }
  private async control(request: 'close' | 'clear', sessionId?: string, timeoutMs = 2000): Promise<void> {
    if (this.controls.size) throw new DiagnosticsError('busy');
    if (this.failure) throw new DiagnosticsError(this.failure);
    if (!this.worker) throw new DiagnosticsError('writer_unavailable');
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const requestId = ++this.requestSequence;
    const timer = setTimeout(() => { this.controls.delete(requestId); reject(new DiagnosticsError('writer_unavailable')); }, timeoutMs);
    this.controls.set(requestId, { resolve, reject });
    try {
      this.worker.postMessage(request === 'close' ? { type: 'close', requestId, seal: true } satisfies WriterRequest :
        { type: 'clear', requestId, sessionId: sessionId! } satisfies WriterRequest);
      await promise;
    } finally { clearTimeout(timer); this.controls.delete(requestId); }
  }
  /** Uses the persisted DiagnosticsScope session reference, not an OMP/business session ID. */
  async clearSession(sessionId: string): Promise<void> {
    if (!isDiagnosticsId(sessionId)) throw new DiagnosticsError('invalid');
    if (this.closing) throw new DiagnosticsError('writer_unavailable');
    // The control channel must not overtake events already admitted in Main.
    // New observations remain best-effort; a busy writer yields a bounded failure.
    if (!await this.recorder.drain(2000)) throw new DiagnosticsError(this.failure ?? 'busy');
    await this.control('clear', sessionId);
  }
  close(timeoutMs = 2000): Promise<DiagnosticsCloseResult> {
    this.closingResult ??= this.closeOnce(timeoutMs);
    return this.closingResult;
  }
  private async closeOnce(timeoutMs: number): Promise<DiagnosticsCloseResult> {
    this.closing = true; this.recorder.stopAdmission();
    const started = Date.now();
    let complete = false;
    try {
      const drained = await this.recorder.drain(timeoutMs);
      const remaining = timeoutMs - (Date.now() - started);
      if (drained && remaining > 0) { await this.control('close', undefined, remaining); complete = true; }
    } catch { /* Preserve bounded health and unsealed boot, never throw through app shutdown. */ }
    finally { this.recorder.dispose(); void this.worker?.terminate(); }
    return { status: complete ? 'closed' : 'partial', writtenWatermark: this.watermark,
      ...(this.failure ? { failure: this.failure } : {}) };
  }
}
