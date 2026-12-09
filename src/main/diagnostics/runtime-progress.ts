import type { BosagentRuntimeEvent } from '../../transport/omp-event-projector.js';
import type { DiagnosticsFields, DiagnosticsScope } from '../../shared/diagnostics.js';
import type { DiagnosticsRecorder } from './recorder.js';
import { diagnosticsMessageReference, diagnosticsReference, diagnosticsToolReference } from './omp-adapter.js';

type Progress = DiagnosticsFields['object.progress'];
interface Slot {
  readonly sessionId: string;
  scope: DiagnosticsScope;
  fields: Progress;
  lastAt: number;
  queueAt: number;
  firstUpdate: boolean;
  dirty: boolean;
}
/** Scalar-only observation of actual producer IDs. Does not infer a current run or retain event bodies.
 * Lengths are latest observed JavaScript UTF-16 code units, NOT tokens or cumulative output bytes. */
export class RuntimeProgressDiagnostics {
  private readonly slots = new Map<string, Slot>();
  private timer?: NodeJS.Timeout;
  private closed = false;
  constructor(private readonly recorder: () => DiagnosticsRecorder | undefined) {}

  observe(event: BosagentRuntimeEvent, scope: DiagnosticsScope): boolean {
    try { return this.observeEvent(event, scope); }
    catch { return true; } // A metadata failure cannot suppress ordinary queue failure evidence or business work.
  }
  private observeEvent(event: BosagentRuntimeEvent, scope: DiagnosticsScope): boolean {
    if (this.closed || !this.recorder()) return true;
    if (event.type === 'runtime.status' && event.status === 'interrupted') {
      if (scope.processGeneration) this.finish(event.sessionId,
        event.reason === 'process_failure' ? 'process_lost' : event.reason === 'user_stop' ? 'cancelled' : 'unknown', scope);
      return true;
    }
    if (event.type === 'runtime.prompt-result' || event.type === 'runtime.settled') {
      // Without an explicit run scope we cannot assign dangling objects to this terminal event.
      if (scope.runId) this.finish(event.sessionId,
        event.type === 'runtime.prompt-result' && event.status === 'aborted' ? 'cancelled' : 'unknown', scope, true);
      return true;
    }
    if (event.type !== 'runtime.message' && event.type !== 'runtime.tool' && event.type !== 'runtime.subagent') return true;
    const kind: Progress['kind'] = event.type === 'runtime.message' ? 'message' : event.type === 'runtime.tool' ? 'tool' : 'subagent';
    const id = event.type === 'runtime.message' ? event.messageId : event.type === 'runtime.tool' ? event.callId : event.nativeId;
    const phase: Progress['phase'] = event.type !== 'runtime.subagent' ? event.phase
      : ['completed', 'failed', 'aborted'].includes(event.status) ? 'end' : event.status === 'started' ? 'start' : 'update';
    const now = Date.now();
    const generation = event.origin?.processGeneration;
    const key = `${event.sessionId}\0${generation ?? ''}\0${kind}\0${id ?? 'gap'}`;
    let slot = this.slots.get(key);
    const objectRef = slot?.fields.objectRef ?? (id && generation ? kind === 'message' ? diagnosticsMessageReference(id, generation)
      : kind === 'tool' ? diagnosticsToolReference(id, generation)
        : diagnosticsReference('subagent', id, generation) : undefined);
    if (!slot) {
      if (this.slots.size >= 128) {
        const oldest = this.slots.keys().next().value!;
        const evicted = this.slots.get(oldest)!;
        this.emit(evicted, { ...evicted.fields, phase: 'gap', reason: 'limit', outcome: 'unknown' }, true);
        this.slots.delete(oldest);
      }
      slot = { sessionId: event.sessionId, scope: { ...scope }, fields: { kind, ...(objectRef ? { objectRef } : {}),
        phase: objectRef ? phase : 'gap', outcome: 'unknown', updateCount: 0 }, lastAt: now, queueAt: now, firstUpdate: true, dirty: false };
      this.slots.set(key, slot);
      if (objectRef && phase !== 'start') this.emit(slot, { ...slot.fields, phase: 'gap', reason: 'mapping_missing' }, true);
    }
    if (slot.scope.runId !== scope.runId && slot.dirty) this.flushSlot(slot, true);
    const previousStage = slot.fields.stage;
    slot.scope = { ...scope }; // Never carry a previous event's run into a scope that explicitly lacks one.
    const inputSeq = scope.inputSeq;
    const outcome: Progress['outcome'] = event.type === 'runtime.tool' && phase === 'end'
      ? event.isError === true ? 'failed' : event.isError === false ? 'succeeded' : 'unknown'
      : event.type === 'runtime.subagent' ? event.status === 'completed' ? 'succeeded'
        : event.status === 'failed' ? 'failed' : event.status === 'aborted' ? 'cancelled' : 'unknown' : 'unknown';
    slot.fields = { kind, ...(objectRef ? { objectRef } : {}), phase: objectRef ? phase : 'gap', outcome,
      updateCount: slot.fields.updateCount + (phase === 'update' ? 1 : 0),
      ...(event.type === 'runtime.message' ? { textCodeUnits: event.text.length, ...(event.thinkingPhase ? { stage: event.thinkingPhase } : {}) } : {}),
      ...(event.type === 'runtime.tool' ? {
        ...(event.args !== undefined ? { argsCodeUnits: event.args.length } : {}),
        ...(event.output !== undefined ? { outputCodeUnits: event.output.length } : {}) } : {}),
      ...(event.type === 'runtime.subagent' ? { stage: event.status, ...(event.output !== undefined ? { outputCodeUnits: event.output.length } : {}) } : {}),
      ...(slot.fields.firstInputSeq !== undefined ? { firstInputSeq: inputSeq === undefined ? slot.fields.firstInputSeq : Math.min(slot.fields.firstInputSeq, inputSeq) } : inputSeq !== undefined ? { firstInputSeq: inputSeq } : {}),
      ...(inputSeq !== undefined ? { lastInputSeq: Math.max(slot.fields.lastInputSeq ?? inputSeq, inputSeq) } : slot.fields.lastInputSeq !== undefined ? { lastInputSeq: slot.fields.lastInputSeq } : {}),
      ...(!objectRef ? { reason: 'absent' as const } : {}),
    };
    slot.dirty = true;
    const firstProgress = phase === 'update' && slot.firstUpdate;
    const critical = phase !== 'update' || (event.type === 'runtime.subagent' && previousStage !== event.status) ||
      (event.type === 'runtime.message' && (event.thinkingPhase === 'thinking_start' || event.thinkingPhase === 'thinking_end') && previousStage !== event.thinkingPhase);
    const sample = critical || firstProgress || now - slot.lastAt >= 1000;
    const sampleQueue = critical || firstProgress || now - slot.queueAt >= 1000;
    if (sampleQueue) slot.queueAt = now;
    if (phase === 'update') slot.firstUpdate = false;
    if (sample) this.flushSlot(slot, critical || firstProgress);
    if (phase === 'end') this.slots.delete(key);
    this.schedule();
    return sampleQueue;
  }
  private emit(slot: Slot, fields: Progress, critical: boolean): void {
    try { this.recorder()?.bind(slot.scope).emit('object.progress', fields, critical); }
    catch { /* Diagnostics must never change runtime event application. */ }
  }
  private flushSlot(slot: Slot, critical: boolean): void {
    this.emit(slot, slot.fields, critical);
    slot.fields = { ...slot.fields, updateCount: 0, firstInputSeq: undefined, lastInputSeq: undefined };
    slot.lastAt = Date.now(); slot.dirty = false;
  }
  private schedule(): void {
    if (this.timer || this.closed) return;
    let delay = Infinity;
    for (const slot of this.slots.values()) if (slot.dirty) delay = Math.min(delay, Math.max(0, 1000 - (Date.now() - slot.lastAt)));
    if (!Number.isFinite(delay)) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      try {
        const now = Date.now();
        for (const slot of this.slots.values()) if (slot.dirty && now - slot.lastAt >= 1000) this.flushSlot(slot, false);
        this.schedule();
      } catch { /* Timer metadata errors are isolated too. */ }
    }, delay);
    this.timer.unref?.();
  }
  private finish(sessionId: string, outcome: Progress['outcome'], scope?: DiagnosticsScope, matchRun = false): void {
    for (const [key, slot] of this.slots) {
      if (slot.sessionId !== sessionId || (scope?.processGeneration && slot.scope.processGeneration !== scope.processGeneration) ||
        (matchRun && slot.scope.runId !== scope?.runId)) continue;
      this.emit(slot, { ...slot.fields, phase: slot.fields.objectRef ? 'end' : 'gap', outcome }, true);
      this.slots.delete(key);
    }
    if (!this.slots.size && this.timer) { clearTimeout(this.timer); this.timer = undefined; }
  }
  sessionExited(sessionId: string, processGeneration?: string): void {
    this.finish(sessionId, 'process_lost', processGeneration ? { processGeneration: diagnosticsReference('process', processGeneration) } : undefined);
  }
  dispose(): void {
    this.closed = true;
    if (this.timer) { clearTimeout(this.timer); this.timer = undefined; }
    for (const slot of this.slots.values()) this.emit(slot, { ...slot.fields,
      phase: slot.fields.objectRef ? 'end' : 'gap', outcome: 'unknown', reason: 'disposed' }, true);
    this.slots.clear();
  }
}
