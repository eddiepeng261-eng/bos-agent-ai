import {
  type DiagnosticsFields,
  type DiagnosticsName,
  type DiagnosticsScope,
  type EvidenceCoverage,
  type EvidenceSourceCoverage,
  DIAGNOSTICS_CANONICAL_SOURCES,
} from "../../shared/diagnostics.js";
import type { DiagnosticsRecorder } from "./recorder.js";
import { diagnosticsMessageReference, diagnosticsOperationReference, diagnosticsSessionReference } from "./omp-adapter.js";

export class HostDiagnosticsAdapter {
  private readonly counts: Record<string, number> = Object.create(null);
  private readonly rejected: Record<string, number> = Object.create(null);
  private readonly phoneObservations = new Map<string, string>();

  constructor(private readonly recorder: DiagnosticsRecorder) {
    for (const src of DIAGNOSTICS_CANONICAL_SOURCES) {
      this.counts[src] = 0;
      this.rejected[src] = 0;
    }
  }

  private safeEmit<K extends DiagnosticsName>(sourceKey: string, scope: DiagnosticsScope, name: K, fields: DiagnosticsFields[K], critical = true): boolean {
    try {
      const bound = this.recorder.bind(scope);
      const res = bound.emit(name, fields, critical);
      if (res.status !== "admitted") {
        this.rejected[sourceKey] = (this.rejected[sourceKey] ?? 0) + 1;
        return false;
      }
      this.counts[sourceKey] = (this.counts[sourceKey] ?? 0) + 1;
      return true;
    } catch {
      // Diagnostic failure must never leak to business caller
      this.rejected[sourceKey] = (this.rejected[sourceKey] ?? 0) + 1;
      return false;
    }
  }

  recordComputerOperation(scope: DiagnosticsScope, fields: DiagnosticsFields["computer.operation"]): boolean {
    return this.safeEmit("computer.operation", scope, "computer.operation", fields, false);
  }

  recordStartup(scope: DiagnosticsScope, fields: DiagnosticsFields["host.startup"]): boolean {
    return this.safeEmit("host.startup", scope, "host.startup", fields);
  }

  recordResolver(scope: DiagnosticsScope, fields: DiagnosticsFields["host.resolver"]): boolean {
    return this.safeEmit("host.resolver", scope, "host.resolver", fields);
  }

  recordSessionLifecycle(scope: DiagnosticsScope, fields: DiagnosticsFields["session.lifecycle"]): boolean {
    return this.safeEmit("session.lifecycle", scope, "session.lifecycle", fields);
  }

  recordAuthModel(scope: DiagnosticsScope, fields: DiagnosticsFields["host.auth_model"]): boolean {
    return this.safeEmit("host.auth_model", scope, "host.auth_model", fields);
  }

  recordSandbox(scope: DiagnosticsScope, fields: DiagnosticsFields["host.sandbox"]): boolean {
    return this.safeEmit("host.sandbox", scope, "host.sandbox", fields);
  }

  recordPromptAdmission(scope: DiagnosticsScope, fields: DiagnosticsFields["prompt.admission"]): boolean {
    return this.safeEmit("prompt.admission", scope, "prompt.admission", fields);
  }

  recordPromptConfig(scope: DiagnosticsScope, fields: DiagnosticsFields["prompt.config"]): boolean {
    return this.safeEmit("prompt.config", scope, "prompt.config", fields);
  }

  recordRpc(scope: DiagnosticsScope, fields: DiagnosticsFields["rpc.command"]): boolean {
    return this.safeEmit("rpc.command", scope, "rpc.command", fields);
  }

  recordMessageQueue(scope: DiagnosticsScope, fields: DiagnosticsFields["host.message_queue"]): boolean {
    return this.safeEmit("host.message_queue", scope, "host.message_queue", fields);
  }

  recordEventQueue(scope: DiagnosticsScope, fields: DiagnosticsFields["host.event_queue"]): boolean {
    return this.safeEmit("host.event_queue", scope, "host.event_queue", fields, fields.outcome === "failed" || fields.stage === "recovered");
  }

  recordProvenanceGap(scope: DiagnosticsScope, fields: DiagnosticsFields["provenance.gap"]): boolean {
    return this.safeEmit("provenance.gap", scope, "provenance.gap", fields);
  }

  recordApproval(scope: DiagnosticsScope, fields: DiagnosticsFields["host.approval"]): boolean {
    return this.safeEmit("host.approval", scope, "host.approval", fields);
  }

  recordGateway(scope: DiagnosticsScope, fields: DiagnosticsFields["gateway.request"]): boolean {
    return this.safeEmit("gateway.request", scope, "gateway.request", fields);
  }

  recordWorktree(scope: DiagnosticsScope, fields: DiagnosticsFields["host.worktree"]): boolean {
    return this.safeEmit("host.worktree", scope, "host.worktree", fields);
  }

  recordScheduled(scope: DiagnosticsScope, fields: DiagnosticsFields["host.scheduled"]): boolean {
    return this.safeEmit("host.scheduled", scope, "host.scheduled", fields);
  }

  recordCapability(scope: DiagnosticsScope, fields: DiagnosticsFields["host.capability"]): boolean {
    return this.safeEmit("host.capability", scope, "host.capability", fields);
  }

  recordRendererReceipt(scope: DiagnosticsScope, fields: DiagnosticsFields["renderer.receipt"]): boolean {
    return this.safeEmit("renderer.receipt", scope, "renderer.receipt", fields);
  }

  recordProcessLifecycle(scope: DiagnosticsScope, fields: DiagnosticsFields["process.lifecycle"]): boolean {
    return this.safeEmit("process.lifecycle", scope, "process.lifecycle", fields);
  }

  recordFile(scope: DiagnosticsScope, fields: DiagnosticsFields["file.operation"]): boolean {
    return this.safeEmit("file.operation", scope, "file.operation", fields);
  }

  recordFailure(scope: DiagnosticsScope, fields: DiagnosticsFields["host.failure"]): boolean {
    return this.safeEmit("host.failure", scope, "host.failure", fields);
  }

  get appBootId(): string { return this.recorder.appBootId; }

  recordReplySyncTerminal(scope: DiagnosticsScope, fields: DiagnosticsFields["host.reply_sync"]): boolean {
    return this.safeEmit("host.reply_sync", scope, "host.reply_sync", fields);
  }

  recordCredentialStorage(fields: DiagnosticsFields["host.credential_storage"]): boolean {
    return this.safeEmit("host.credential_storage", { hostOperationId: fields.operationId }, "host.credential_storage", fields);
  }

  recordAppNotification(scope: DiagnosticsScope, fields: DiagnosticsFields["host.app_notification"]): boolean {
    return this.safeEmit("host.app_notification", scope, "host.app_notification", fields);
  }

  recordRemoteCommand(scope: DiagnosticsScope, fields: DiagnosticsFields["host.remote_command"]): boolean {
    return this.safeEmit("host.remote_command", scope, "host.remote_command", fields);
  }

  recordPhoneTurn(context: { sessionId: string; requestId: string; generation: number },
    fields: DiagnosticsFields["host.phone_turn"], inputId?: string): boolean {
    const { sessionId, requestId, generation } = context;
    const key = `${sessionId}:${requestId}:${fields.stage}`;
    const observation = JSON.stringify([generation, fields, inputId]);
    if (this.phoneObservations.get(key) === observation) return true;
    const recorded = this.safeEmit("host.remote_command", {
      sessionId: diagnosticsSessionReference(sessionId), hostOperationId: diagnosticsOperationReference(requestId), generation,
    }, "host.phone_turn", { ...fields, ...(inputId ? { inputRef: diagnosticsMessageReference(inputId) } : {}) });
    if (recorded) {
      this.phoneObservations.delete(key);
      this.phoneObservations.set(key, observation);
      if (this.phoneObservations.size > 256) this.phoneObservations.delete(this.phoneObservations.keys().next().value!);
    }
    return recorded;
  }

  recordFigma(scope: DiagnosticsScope, fields: DiagnosticsFields["host.figma"]): boolean {
    return this.safeEmit("host.figma", scope, "host.figma", fields);
  }

  recordRuntimeFailure(scope: DiagnosticsScope, fields: DiagnosticsFields["runtime.failure"]): boolean {
    return this.safeEmit("runtime.failure", scope, "runtime.failure", fields);
  }

  getCoverage(issues: readonly string[] = []): EvidenceCoverage {
    const hasMissing = issues.includes("missing");
    const isCorrupt = issues.includes("corrupt");
    const sources: Record<string, EvidenceSourceCoverage> = Object.create(null);
    let observed = false;
    for (const src of DIAGNOSTICS_CANONICAL_SOURCES) {
      const eventCount = this.counts[src] ?? 0;
      const droppedCount = this.rejected[src] ?? 0;
      observed ||= eventCount > 0;
      // Health counters do not retain operation boundaries or prove a sealed
      // scope. Only the exported event reader can assess those milestones.
      sources[src] = { status: isCorrupt ? "missing" : eventCount > 0 ? "partial" : hasMissing ? "missing" : "uncovered",
        eventCount, ...(droppedCount > 0 ? { droppedCount } : {}) };
    }
    return { status: isCorrupt || !observed ? "unavailable" : "partial",
      issues: [...issues, "scope_not_proven"], sources };
  }

  get health() {
    return {
      counts: { ...this.counts },
      rejected: { ...this.rejected },
    };
  }
}
