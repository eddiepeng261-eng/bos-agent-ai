import type { AgentState } from '../../shared/agent';
import type { RendererQueueInteractionInput, RendererReceiptInput } from '../../shared/diagnostics-publication';
import type { DiagnosticsScope } from '../../shared/diagnostics';
import type { DiagnosticsRecorder } from './recorder';
import { diagnosticsSessionReference, diagnosticsRunReference, diagnosticsReference } from './omp-adapter';

interface Owner { readonly senderId: number; readonly frameId: string }
interface Source extends Owner { readonly id: string; readonly reference: string }
interface Publication { readonly source: Source; readonly scope: DiagnosticsScope; readonly sequence: number; readonly createdAt: number }
interface Stream {
  runId: string | null; scope: DiagnosticsScope; lastAt: number; count: number;
  status: AgentState['status']; busy: boolean; generation: number; queued: number; queueRevision: number; approvals: number; tools: number; activeTools: number;
}
/** Delivery identity never changes business equality; only bounded scalar metadata is retained. */
export class DiagnosticsPublications {
  private source?: Source;
  private counter = 0;
  private readonly pending = new Map<string, Publication>();
  private readonly streams = new Map<string, Stream>();
  private remaining = 128;
  private refillAt = 0;
  constructor(private readonly bootId: string, private readonly recorder: () => DiagnosticsRecorder | undefined) {}
  hello(owner: Owner, id: string): void {
    this.source = { ...owner, id, reference: diagnosticsReference('renderer', id) };
    this.pending.clear(); this.streams.clear();
  }
  prepare(owner: Owner, state: AgentState): string | undefined {
    const source = this.source;
    if (!source || source.senderId !== owner.senderId || source.frameId !== owner.frameId) return undefined;
    const publicationRef = `p-${this.bootId}-${++this.counter}`, now = Date.now(), key = state.sessionId ?? '';
    let stream = this.streams.get(key);
    const first = !stream || stream.runId !== state.runId;
    if (!stream || stream.runId !== state.runId) {
      if (!stream && this.streams.size >= 64) this.streams.delete(this.streams.keys().next().value!);
      stream = { runId: state.runId, scope: {
        sourceInstanceId: source.reference, generation: state.generation,
        ...(state.sessionId ? { sessionId: diagnosticsSessionReference(state.sessionId) } : {}),
        ...(state.runId ? { runId: diagnosticsRunReference(state.runId) } : {}),
      }, lastAt: 0, count: 0, status: state.status, busy: state.busy, generation: state.generation,
        queued: state.queuedMessages.length, queueRevision: state.queueRevision,
        approvals: state.ui.length, tools: state.tools.length, activeTools: state.inFlightToolCallIds.length };
      this.streams.set(key, stream);
    }
    // Every publication uses the supplied state, including a cleared terminal runId.
    stream.scope = { sourceInstanceId: source.reference, generation: state.generation,
      ...(state.sessionId ? { sessionId: diagnosticsSessionReference(state.sessionId) } : {}),
      ...(state.runId ? { runId: diagnosticsRunReference(state.runId) } : {}) };
    const transition = first || stream.generation !== state.generation || stream.queued !== state.queuedMessages.length || stream.status !== state.status || stream.busy !== state.busy ||
      stream.queueRevision !== state.queueRevision || stream.approvals !== state.ui.length ||
      stream.tools !== state.tools.length || stream.activeTools !== state.inFlightToolCallIds.length;
    stream.count++;
    if (transition || now - stream.lastAt >= 1000) {
      const lastToolRef = state.tools.at(-1)?.diagnosticToolRef;
      const approvalRef = state.ui.at(-1)?.diagnosticApprovalRef, lastQueued = state.queuedMessages.at(-1);
      const withdrawableCount = state.queuedMessages.filter((item) => item.withdrawable).length;
      // Only bounded tail identities; never walk turnGroups, messages, tool bodies or outputs.
      try { this.recorder()?.bind(stream.scope).emit('projection.prepared', {
        publicationRef, sequence: state.sequence, batchCount: stream.count,
        status: state.status, busy: state.busy, generation: state.generation, queueRevision: state.queueRevision,
        queuedCount: state.queuedMessages.length, approvalCount: state.ui.length,
        queuedWithdrawableCount: withdrawableCount,
        toolCount: state.tools.length, inFlightCount: state.inFlightToolCallIds.length,
        ...(lastToolRef ? { lastToolRef } : {}),
        ...(approvalRef ? { lastApprovalRef: approvalRef } : {}),
        ...(lastQueued ? {
          lastQueuedRef: diagnosticsReference('queue', lastQueued.id),
          lastQueuedWithdrawable: lastQueued.withdrawable,
        } : {}),
      }, transition); } catch { /* Diagnostic metadata never changes publication delivery. */ }
      stream.count = 0; stream.lastAt = now;
    }
    stream.status = state.status; stream.busy = state.busy; stream.queueRevision = state.queueRevision;
    stream.generation = state.generation; stream.queued = state.queuedMessages.length;
    stream.approvals = state.ui.length; stream.tools = state.tools.length; stream.activeTools = state.inFlightToolCallIds.length;
    if (this.pending.size >= 2048) this.pending.delete(this.pending.keys().next().value!);
    this.pending.set(publicationRef, { source, scope: stream.scope, sequence: state.sequence, createdAt: now });
    return publicationRef;
  }
  receipt(owner: Owner, sourceId: string, receipt: RendererReceiptInput): boolean {
    const source = this.source, now = Date.now();
    if (!source || source.id !== sourceId || source.senderId !== owner.senderId || source.frameId !== owner.frameId) return false;
    const elapsed = now - this.refillAt;
    if (elapsed >= 1000) { this.remaining = Math.min(128, this.remaining + Math.floor(elapsed / 1000) * 32); this.refillAt = now; }
    if (!this.remaining) return false;
    this.remaining--;
    const item = receipt.publicationRef ? this.pending.get(receipt.publicationRef) : undefined;
    if (!item || item.source !== source || item.sequence !== receipt.sequence || now - item.createdAt > 60_000) {
      try { this.recorder()?.bind({ sourceInstanceId: source.reference }).emit('renderer.receipt', {
        decision: receipt.decision, sequence: receipt.sequence, transitionKind: receipt.transitionKind,
        reasonCode: 'unconfirmed_publication', ...(receipt.batchCount ? { batchCount: receipt.batchCount } : {}),
      }, true); } catch { /* Receipt validation is independent of diagnostic availability. */ }
      return false;
    }
    this.pending.delete(receipt.publicationRef!);
    try { this.recorder()?.bind(item.scope).emit('renderer.receipt', receipt,
      receipt.decision !== 'adopted' || receipt.transitionKind !== 'batch_progress'); } catch { /* Diagnostics are best effort. */ }
    return true;
  }

  queueInteraction(owner: Owner, sourceId: string, input: RendererQueueInteractionInput): boolean {
    const source = this.source, now = Date.now();
    if (!source || source.id !== sourceId || source.senderId !== owner.senderId || source.frameId !== owner.frameId) return false;
    const elapsed = now - this.refillAt;
    if (elapsed >= 1000) { this.remaining = Math.min(128, this.remaining + Math.floor(elapsed / 1000) * 32); this.refillAt = now; }
    if (!this.remaining) return false;
    this.remaining--;
    const scope: DiagnosticsScope = {
      sourceInstanceId: source.reference,
      sessionId: diagnosticsSessionReference(input.sessionId),
      generation: input.generation,
      ...(input.runId ? { runId: diagnosticsRunReference(input.runId) } : {}),
    };
    try {
      this.recorder()?.bind(scope).emit('host.message_queue', {
        queueId: diagnosticsReference('queue', input.queueId),
        queueRevision: input.queueRevision,
        action: input.interaction === 'click' ? 'ui_interject_click' : 'ui_availability',
        ...(input.interaction === 'availability' ? { availability: input.availability } : {}),
        outcome: 'succeeded',
        ...(input.reasonCode ? { reasonCode: input.reasonCode } : {}),
      }, input.interaction === 'click' || input.availability === 'disabled');
    } catch { /* UI diagnostics must not change the queue action. */ }
    return true;
  }
}
