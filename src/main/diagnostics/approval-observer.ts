import { randomUUID } from 'node:crypto';
import type { BosagentRuntimeEvent } from '../../transport/omp-event-projector.js';
import type { DiagnosticsFields, DiagnosticsScope } from '../../shared/diagnostics.js';
import type { HostDiagnosticsAdapter } from './host-adapter.js';
import { diagnosticsOperationReference, diagnosticsReference, diagnosticsToolReference } from './omp-adapter.js';

type ApprovalFields = DiagnosticsFields['host.approval'];
export interface ApprovalObservation {
  readonly sessionId: string;
  readonly scope: DiagnosticsScope;
  readonly approvalId: string;
  readonly toolCallId?: string;
}
/** Cache only provenance captured at the request, never derive it from the current run. */
export class ApprovalDiagnostics {
  private readonly requests = new Map<string, ApprovalObservation>();
  constructor(private readonly adapter: () => HostDiagnosticsAdapter | undefined) {}
  private key(sessionId: string, requestId: string, generation?: string): string { return `${sessionId}\0${generation ?? ''}\0${requestId}`; }
  observe(event: BosagentRuntimeEvent, scope: DiagnosticsScope): void {
    if (!this.adapter()) return;
    if (event.type === 'runtime.ui-cancel') {
      const item = this.get(event.sessionId, event.requestId, event.origin?.processGeneration);
      this.emit(item, 'revoked', 'failed', 'failed');
      this.done(event.sessionId, event.requestId, event.origin?.processGeneration);
      return;
    }
    if (event.type !== 'runtime.ui-request' ||
        (!event.toolCallId && !(event.method === 'select' && event.options?.includes('Approve') && event.options.includes('Deny')))) return;
    const key = this.key(event.sessionId, event.requestId, event.origin?.processGeneration);
    if (this.requests.size >= 512 && !this.requests.has(key)) {
      const oldest = this.requests.keys().next().value!;
      this.adapter()?.recordProvenanceGap(this.requests.get(oldest)!.scope, { boundary: 'tool', reason: 'limit', count: 1 });
      this.requests.delete(oldest);
    }
    const generation = event.origin?.processGeneration;
    this.requests.set(key, {
      sessionId: event.sessionId,
      scope: { ...scope, hostOperationId: diagnosticsOperationReference(randomUUID()) },
      approvalId: diagnosticsReference('approval', event.requestId, generation),
      ...(event.toolCallId && generation ? { toolCallId: diagnosticsToolReference(event.toolCallId, generation) } : {}),
    });
  }
  get(sessionId: string, requestId: string, generation?: string): ApprovalObservation | undefined { return this.requests.get(this.key(sessionId, requestId, generation)); }
  emit(item: ApprovalObservation | undefined, decision: ApprovalFields['decision'], phase: ApprovalFields['phase'], outcome: ApprovalFields['outcome'], reasonCode?: ApprovalFields['reasonCode']): void {
    if (!item) return;
    this.adapter()?.recordApproval(item.scope, { approvalId: item.approvalId, ...(item.toolCallId ? { toolCallId: item.toolCallId } : {}), decision, phase, outcome, ...(reasonCode ? { reasonCode } : {}) });
  }
  done(sessionId: string, requestId: string, generation?: string): void { this.requests.delete(this.key(sessionId, requestId, generation)); }
  exited(sessionId: string, generation: string): void {
    for (const [key, item] of this.requests) if (item.sessionId === sessionId && item.scope.processGeneration === diagnosticsReference('process', generation)) {
      this.emit(item, 'revoked', 'failed', 'failed'); this.requests.delete(key);
    }
  }
}
