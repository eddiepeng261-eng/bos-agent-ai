/// <reference lib="es2024.promise" />
import {
  DIAGNOSTICS_LIMITS as L, isDiagnosticsId, validateFields, validateScope,
  captureDiagnosticsSource, captureDiagnosticsInputCause, estimateEventBytes, type DiagnosticsEvent, type DiagnosticsFields, type DiagnosticsName, type DiagnosticsScope,
  type EmitResult,
} from '../../shared/diagnostics';

export interface WriterBatch { readonly batchId: number; readonly events: readonly DiagnosticsEvent[] }
export interface RecorderOptions {
  readonly appBootId: string; readonly buildRef: string; readonly runtimeRef: string;
  readonly send: (batch: WriterBatch) => void;
}
export interface BoundDiagnosticsRecorder {
  emit<K extends DiagnosticsName>(name: K, fields: DiagnosticsFields[K], critical?: boolean): EmitResult;
}
interface Loss { reason: 'overload' | 'invalid' | 'writer_unavailable'; category: 'ordinary' | 'critical'; count: number; firstSeq: number; lastSeq: number }

/** Main owns identities and credit until commit acknowledgement, never until postMessage. */
export class DiagnosticsRecorder {
  private sequence = 0;
  private batchSequence = 0;
  private pending: DiagnosticsEvent[] = [];
  private readonly inFlight = new Map<number, readonly DiagnosticsEvent[]>();
  private readonly losses: Loss[] = [];
  private bytes = 0;
  private count = 0;
  private ordinaryBytes = 0;
  private ordinaryCount = 0;
  private readonly criticalIds = new Set<string>();
  private timer?: NodeJS.Timeout;
  private ready = false;
  private closed = false;
  private failure = false;
  private written = 0;
  private dropped = 0;
  private readonly drainListeners = new Set<(drained: boolean) => void>();
  private runtimeRef: string;
  constructor(private readonly options: RecorderOptions) {
    if (![options.appBootId, options.buildRef, options.runtimeRef].every(isDiagnosticsId)) throw new Error('invalid diagnostics identity');
    this.runtimeRef = options.runtimeRef;
  }
  get appBootId(): string { return this.options.appBootId; }
  setVerifiedRuntimeReference(runtimeRef: string): void {
    if (!isDiagnosticsId(runtimeRef)) throw new Error('invalid runtime reference');
    this.runtimeRef = runtimeRef;
  }
  bind(scope: DiagnosticsScope): BoundDiagnosticsRecorder {
    validateScope(scope);
    const fixed = Object.freeze({ ...scope });
    return { emit: (name, fields, critical = name !== 'execution.observed') => {
      try { return this.emit(fixed, name, fields, critical); }
      catch {
        this.loss('invalid', critical ? 'critical' : 'ordinary', ++this.sequence);
        return { status: 'invalid' };
      }
    } };
  }
  private loss(reason: Loss['reason'], category: Loss['category'], seq: number): void {
    this.dropped++;
    const existing = this.losses.find((entry) => entry.reason === reason && entry.category === category);
    if (existing) { existing.count++; existing.lastSeq = seq; }
    else this.losses.push({ reason, category, count: 1, firstSeq: seq, lastSeq: seq });
  }
  private hasCredit(critical: boolean): boolean {
    return this.bytes + L.eventBytes <= L.queueBytes && this.count < L.queueEvents &&
      (critical || (this.ordinaryBytes + L.eventBytes <= L.queueBytes - L.criticalReserveBytes &&
        this.ordinaryCount < L.queueEvents - L.criticalReserveEvents));
  }
  private enqueue(event: DiagnosticsEvent, critical: boolean): void {
    this.pending.push(event); this.bytes += L.eventBytes; this.count++;
    if (critical) this.criticalIds.add(event.eventId);
    else { this.ordinaryBytes += L.eventBytes; this.ordinaryCount++; }
  }
  private appendLosses(): void {
    while (this.losses.length && this.hasCredit(true)) {
      const loss = this.losses.shift()!;
      const seq = ++this.sequence;
      this.enqueue({ schemaVersion: 1, eventId: `${this.options.appBootId}:${seq}`,
        appBootId: this.options.appBootId, eventSeq: seq, observedAt: Date.now(),
        buildRef: this.options.buildRef, runtimeRef: this.runtimeRef, scope: {},
        name: 'diagnostics.loss', fields: loss }, true);
    }
  }
  private emit<K extends DiagnosticsName>(scope: DiagnosticsScope, name: K, fields: DiagnosticsFields[K], critical: boolean): EmitResult {
    if (this.closed) return { status: 'closed' };
    const seq = ++this.sequence;
    try { validateFields(name, fields); }
    catch { this.loss('invalid', critical ? 'critical' : 'ordinary', seq); return { status: 'invalid' }; }
    if (!this.hasCredit(critical) || this.failure) {
      this.loss(this.failure ? 'writer_unavailable' : 'overload', critical ? 'critical' : 'ordinary', seq);
      return { status: 'dropped' };
    }
    // All members are bounded scalars; capture source now, never retain caller-owned mutable objects.
    const fixedFields = { ...fields,
      ...('transport' in fields && fields.transport ? { transport: { ...fields.transport } } : {}),
      ...('source' in fields && fields.source ? { source: captureDiagnosticsSource(fields.source) } : {}),
      ...('inputCause' in fields ? { inputCause: captureDiagnosticsInputCause(fields.inputCause) } : {}) };
    const event = { schemaVersion: 1, eventId: `${this.options.appBootId}:${seq}`,
      appBootId: this.options.appBootId, eventSeq: seq, observedAt: Date.now(),
      buildRef: this.options.buildRef, runtimeRef: this.runtimeRef,
      scope, name, fields: fixedFields } as DiagnosticsEvent;
    if (estimateEventBytes(event) > L.eventBytes) {
      this.loss('invalid', critical ? 'critical' : 'ordinary', seq);
      return { status: 'invalid', reason: 'oversize' };
    }
    this.enqueue(event, critical);
    if (name === 'execution.ended' || this.pending.length * L.eventBytes >= L.batchBytes) this.flush();
    else if (!this.timer) this.timer = setTimeout(() => { this.timer = undefined; this.flush(); }, 100);
    return { status: 'admitted', eventId: event.eventId };
  }
  setReady(): void { this.ready = true; this.failure = false; this.appendLosses(); this.flush(); }
  flush(): void {
    if (!this.ready || this.failure) return;
    if (this.timer) { clearTimeout(this.timer); this.timer = undefined; }
    while (this.pending.length && this.inFlight.size < L.inFlight) {
      const events = this.pending.splice(0, Math.min(L.batchEvents, Math.floor(L.batchBytes / L.eventBytes)));
      const batchId = ++this.batchSequence;
      this.inFlight.set(batchId, events);
      try { this.options.send({ batchId, events }); }
      catch { this.markUnavailable(); return; }
    }
  }
  acknowledge(batchId: number): void {
    const events = this.inFlight.get(batchId);
    if (!events) return;
    this.inFlight.delete(batchId);
    for (const event of events) {
      this.count--; this.bytes -= L.eventBytes; this.written++;
      if (!this.criticalIds.delete(event.eventId)) { this.ordinaryCount--; this.ordinaryBytes -= L.eventBytes; }
    }
    this.appendLosses(); this.flush();
    if (!this.count && !this.losses.length) for (const listener of this.drainListeners) listener(true);
  }
  markUnavailable(): void {
    this.ready = false; this.failure = true;
    for (const listener of this.drainListeners) listener(false);
    this.drainListeners.clear();
  }
  /** Explicit single recovery is owned by service; preserves original eventId and order. */
  replayUnconfirmed(): void {
    this.pending = [...this.inFlight.values()].flat().concat(this.pending);
    this.inFlight.clear(); this.ready = false; this.failure = false;
  }
  get health() {
    return { observed: this.sequence, written: this.written, dropped: this.dropped,
      queueBytes: this.bytes, queueEvents: this.count, inFlight: this.inFlight.size,
      unavailable: this.failure, lossPending: this.losses.reduce((sum, item) => sum + item.count, 0) } as const;
  }
  async drain(timeoutMs = 2000): Promise<boolean> {
    this.appendLosses(); this.flush();
    if (!this.count && !this.losses.length) return true;
    if (this.failure) return false;
    if (this.drainListeners.size >= 32) return false;
    const { promise, resolve } = Promise.withResolvers<boolean>();
    const done = (drained: boolean) => { clearTimeout(timer); this.drainListeners.delete(done); resolve(drained); };
    const timer = setTimeout(() => { this.drainListeners.delete(done); resolve(false); }, timeoutMs);
    this.drainListeners.add(done);
    return promise;
  }
  stopAdmission(): void { this.closed = true; }
  dispose(): void {
    this.stopAdmission(); this.markUnavailable();
    clearTimeout(this.timer);
  }
}
