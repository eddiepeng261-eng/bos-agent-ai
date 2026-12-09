import { createStore, type StoreApi } from "zustand/vanilla";
import { initialAgentState, mergeAgentState, failBusyAgents, type AgentState, type AgentStateView } from "../../shared/agent";
import type { RendererReceiptInput } from "../../shared/diagnostics-publication";

export type RendererReceipt = RendererReceiptInput;
export type RendererReceiptObserver = (receipt: RendererReceipt) => void;
export type AgentProjection = {
  readonly agents: Readonly<Record<string, AgentStateView>>;
  readonly globalAgent: AgentStateView;
};
type WritableAgentProjection = {
  agents: Record<string, AgentState>;
  globalAgent: AgentState;
};
export type AgentStateStore = Pick<StoreApi<AgentProjection>, "getState" | "getInitialState" | "subscribe">;

/** Main owns runs and queues. All Renderer event, snapshot and command replies
 * converge here using the existing generation/sequence protocol. */
export class AgentModel {
  private readonly store = createStore<WritableAgentProjection>(() => ({ agents: {}, globalAgent: initialAgentState() }));
  private readonly removed = new Map<string, AgentState>();
  private readonly progress = new Map<string, { count: number; lastAt: number }>();
  readonly stateStore: AgentStateStore = this.store;

  constructor(private readonly receiptObserver?: RendererReceiptObserver) {}

  private emitReceipt(receipt: RendererReceipt): void {
    try { this.receiptObserver?.(receipt); }
    catch { /* diagnostic isolation */ }
  }
  apply(state: AgentState, states?: Record<string, AgentState>, publicationRef?: string, publications?: Readonly<Record<string, string>>): void {
    const previous = this.store.getState();
    let agents = previous.agents;
    if (states) {
      for (const id in states) {
        if (!Object.prototype.hasOwnProperty.call(states, id)) continue;
        const incoming = states[id];
        if (!incoming) continue;
        const sourceRef = publications?.[id];
        if (!this.accept(id, incoming)) {
          this.recordReceipt(sourceRef, 'removed', incoming, agents[id]);
          continue;
        }
        const prevAgent = agents[id];
        const next = mergeAgentState(prevAgent, incoming);
        if (next === prevAgent) {
          const isStale = prevAgent && incoming.sequence < prevAgent.sequence;
          this.recordReceipt(sourceRef, isStale ? 'stale' : 'duplicate', incoming, prevAgent);
          continue;
        }
        this.recordReceipt(sourceRef, 'adopted', incoming, prevAgent);
        if (agents === previous.agents) agents = { ...previous.agents };
        agents[id] = next;
      }
    }
    let globalAgent = previous.globalAgent;
    if (state.sessionId) {
      const prevAgent = agents[state.sessionId];
      if (!this.accept(state.sessionId, state)) {
        this.recordReceipt(publicationRef, 'removed', state, prevAgent);
      } else {
        const next = mergeAgentState(prevAgent, state);
        if (next === prevAgent) {
          const isStale = prevAgent && state.sequence < prevAgent.sequence;
          this.recordReceipt(publicationRef, isStale ? 'stale' : 'duplicate', state, prevAgent);
        } else {
          this.recordReceipt(publicationRef, 'adopted', state, prevAgent);
          if (agents === previous.agents) agents = { ...previous.agents };
          agents[state.sessionId] = next;
        }
      }
    } else {
      const next = mergeAgentState(globalAgent, state);
      if (next === globalAgent) {
        const isStale = state.sequence < globalAgent.sequence;
        this.recordReceipt(publicationRef, isStale ? 'stale' : 'duplicate', state, globalAgent);
      } else {
        this.recordReceipt(publicationRef, 'adopted', state, globalAgent);
        globalAgent = next;
      }
    }
    if (agents !== previous.agents || globalAgent !== previous.globalAgent) this.store.setState({ agents, globalAgent });
  }

  private recordReceipt(publicationRef: string | undefined, decision: RendererReceipt['decision'], next: AgentState, prev: AgentState | undefined): void {
    if (!this.receiptObserver) return;
    const pubRef = publicationRef && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/.test(publicationRef)
      ? publicationRef
      : undefined;
    const unconfirmedReason = !pubRef ? 'unconfirmed_publication' as const : undefined;
    const key = next.sessionId ?? '';
    let progress = this.progress.get(key);
    if (!progress) {
      if (this.progress.size >= 64) this.progress.delete(this.progress.keys().next().value!);
      progress = { count: 0, lastAt: 0 }; this.progress.set(key, progress);
    }
    let transitionKind: RendererReceipt['transitionKind'];
    if (!prev || prev.runId !== next.runId || (prev.status === 'idle' && next.status !== 'idle') || (!prev.busy && next.busy)) {
      transitionKind = 'initial';
    } else if ((next.status === 'settled' || next.status === 'stopped' || next.status === 'failed') && prev.status !== next.status) {
      transitionKind = 'terminal';
    } else if (prev.queuedMessages.length !== next.queuedMessages.length || prev.queueRevision !== next.queueRevision) {
      transitionKind = 'queue';
    } else if (prev.ui.length !== next.ui.length) {
      transitionKind = 'approval';
    } else if (prev.tools.length !== next.tools.length || prev.tools.some((t, i) => t.status !== next.tools[i]?.status)) {
      transitionKind = 'tool';
    } else {
      transitionKind = 'batch_progress';
    }
    if (decision !== 'adopted' || transitionKind !== 'batch_progress') {
      const batchCount = decision === 'adopted' && progress.count > 0 ? progress.count : undefined;
      if (decision === 'adopted') { progress.count = 0; progress.lastAt = Date.now(); }
      this.emitReceipt({ ...(pubRef ? { publicationRef: pubRef } : {}), decision, sequence: next.sequence, transitionKind, ...(batchCount ? { batchCount } : {}), ...(unconfirmedReason ? { reasonCode: unconfirmedReason } : {}) });
    } else {
      progress.count++;
      const now = Date.now();
      if (now - progress.lastAt >= 1000) {
        const count = progress.count; progress.count = 0; progress.lastAt = now;
        this.emitReceipt({ ...(pubRef ? { publicationRef: pubRef } : {}), decision, sequence: next.sequence, transitionKind: 'batch_progress', batchCount: count, ...(unconfirmedReason ? { reasonCode: unconfirmedReason } : {}) });
      }
    }
  }

  reportLifetimeRejected(publicationRef?: string, sequence?: number, reasonCode?: RendererReceipt['reasonCode']): void {
    const pubRef = publicationRef && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/.test(publicationRef) ? publicationRef : undefined;
    this.emitReceipt({ ...(pubRef ? { publicationRef: pubRef } : {}), decision: 'lifetime_rejected', sequence: sequence ?? 0, transitionKind: 'terminal', reasonCode: reasonCode ?? (pubRef ? 'lifetime_gate' : 'unconfirmed_publication') });
  }

  reportSchemaRejected(publicationRef?: string, sequence?: number, reasonCode?: RendererReceipt['reasonCode']): void {
    const pubRef = publicationRef && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/.test(publicationRef) ? publicationRef : undefined;
    this.emitReceipt({ ...(pubRef ? { publicationRef: pubRef } : {}), decision: 'schema_rejected', sequence: sequence ?? 0, transitionKind: 'terminal', reasonCode: reasonCode ?? (pubRef ? 'schema_mismatch' : 'unconfirmed_publication') });
  }
  private accept(id: string, state: AgentState): boolean {
    const removed = this.removed.get(id);
    return !removed || state.sequence > removed.sequence;
  }
  remove(id: string): void {
    const previous = this.store.getState();
    if (!previous.agents[id]) return;
    this.removed.set(id, previous.agents[id]);
    const agents = { ...previous.agents }; delete agents[id];
    this.store.setState({ agents });
  }
  reset(): void {
    this.removed.clear();
    this.progress.clear();
    this.store.setState({ agents: {}, globalAgent: initialAgentState() });
  }
  fail(message: string): void {
    const previous = this.store.getState();
    this.store.setState({ agents: failBusyAgents(previous.agents, message),
      globalAgent: { ...previous.globalAgent, busy: false, ui: [], sequence: previous.globalAgent.sequence + 1 } });
  }
}
