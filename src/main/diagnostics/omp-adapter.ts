import { createHash } from "node:crypto";
import type { DiagnosticsFields, DiagnosticsName, DiagnosticsSource, DiagnosticsInputCause, DiagnosticsScope } from "../../shared/diagnostics.js";
import type { OmpNativeSource, OmpInputCause } from "../../shared/omp-provenance.js";
import type { OmpProcessObservation } from "../omp/process-manager.js";
import type { DiagnosticsRecorder } from "./recorder.js";
import type { DiagnosticToolInvocation } from '../../shared/diagnostics-tool-failure.js';

export function diagnosticsReference(namespace: string, identity: string, generation = ""): string {
  if (namespace === "session" && !generation) return diagnosticsSessionReference(identity);
  return createHash("sha256").update(namespace).update("\0").update(generation).update("\0").update(identity).digest("hex");
}
export function diagnosticsSessionReference(sessionId: string): string {
  return createHash("sha256").update("session").update("\0").update("").update("\0").update(sessionId).digest("hex");
}
export function diagnosticsRunReference(runId: string): string {
  return diagnosticsReference("run", runId);
}
export function diagnosticsMessageReference(messageId: string, generation = ""): string {
  return diagnosticsReference("message", messageId, generation);
}
export function diagnosticsToolReference(toolCallId: string, generation = ""): string {
  return diagnosticsReference("tool", toolCallId, generation);
}
export function diagnosticsOperationReference(operationId: string): string {
  return diagnosticsReference("operation", operationId);
}
export function diagnosticsCommandReference(commandId: string): string {
  return diagnosticsReference("command", commandId);
}
export function diagnosticsRpcReference(commandId: string, generation: string): string {
  return diagnosticsReference("rpc", commandId, generation);
}
export function diagnosticsEntryReference(entryId: string, nativeSessionId: string): string {
  return diagnosticsReference("entry", entryId, nativeSessionId);
}
export function diagnosticsNativeSessionReference(nativeSessionId: string): string {
  return diagnosticsReference("native-session", nativeSessionId);
}

/** Only immutable native provenance reaches this adapter. No current-run lookup,
 * content fingerprint, raw frame, user body, custom tool name or path is read. */
export class OmpDiagnosticsAdapter {
  private readonly toolInvocations = new Map<string, DiagnosticToolInvocation>();
  private readonly scopes = new Map<string, DiagnosticsScope>();
  private readonly sources = new WeakMap<OmpNativeSource, DiagnosticsSource>();
  private readonly counters = { frames: 0, explicit: 0, absent: 0, invalid: 0, invalidFacts: 0, rejected: 0 };
  private readonly sessionFeedbackMaps = new Map<string, {
    messages: Map<string, { ref: string; generation: string; count: number }>;
    tools: Map<string, { ref: string; generation: string; count: number }>;
    entries: Map<string, { ref: string; nativeSessionId: string }>;
  }>();
  constructor(private readonly recorder: DiagnosticsRecorder) {}
  get health() { return { ...this.counters }; }
  /** Stateless namespaced references keep dictionaries bounded: raw native IDs
   * cannot smuggle text into default metadata, and msg-N never crosses processes. */
  private ref(namespace: string, identity: string, generation = ""): string {
    return diagnosticsReference(namespace, identity, generation);
  }
  private getSessionMap(sessionId: string) {
    let map = this.sessionFeedbackMaps.get(sessionId);
    if (!map) {
      if (this.sessionFeedbackMaps.size >= 8) {
        const oldest = this.sessionFeedbackMaps.keys().next().value;
        if (oldest !== undefined) this.sessionFeedbackMaps.delete(oldest);
      }
      map = { messages: new Map(), tools: new Map(), entries: new Map() };
      this.sessionFeedbackMaps.set(sessionId, map);
    }
    return map;
  }
  private recordFeedbackRef(sessionId: string, kind: 'messages' | 'tools', rawId: string, ref: string, generation: string) {
    const sessionMap = this.getSessionMap(sessionId);
    const target = sessionMap[kind];
    if (target.size >= 10000) {
      const oldest = target.keys().next().value;
      if (oldest !== undefined) target.delete(oldest);
    }
    const existing = target.get(rawId);
    if (existing) {
      if (existing.generation !== generation) existing.count++;
    } else {
      target.set(rawId, { ref, generation, count: 1 });
    }
  }
  private recordEntryFeedbackRef(sessionId: string, entryId: string, ref: string, nativeSessionId: string) {
    const sessionMap = this.getSessionMap(sessionId);
    if (sessionMap.entries.size >= 10000) {
      const oldest = sessionMap.entries.keys().next().value;
      if (oldest !== undefined) sessionMap.entries.delete(oldest);
    }
    sessionMap.entries.set(entryId, { ref, nativeSessionId });
  }
  getFeedbackReferences(sessionId: string, kind: 'messages' | 'tool' | 'entries', rawIds: readonly string[]): readonly string[] | null {
    if (!rawIds.length) return [];
    const sessionMap = this.sessionFeedbackMaps.get(sessionId);
    if (!sessionMap) return null;
    const result: string[] = [];
    if (kind === 'messages') {
      for (const id of rawIds) {
        const item = sessionMap.messages.get(id);
        if (!item || item.count > 1) return null;
        result.push(item.ref);
      }
    } else if (kind === 'tool') {
      for (const id of rawIds) {
        const item = sessionMap.tools.get(id);
        if (!item || item.count > 1) return null;
        result.push(item.ref);
      }
    } else {
      for (const id of rawIds) {
        const item = sessionMap.entries.get(id);
        if (!item) return null;
        result.push(item.ref);
      }
    }
    return result;
  }
  private source(raw: OmpNativeSource, generation: string): DiagnosticsSource {
    const cached = this.sources.get(raw);
    if (cached) return cached;
    const mapped: DiagnosticsSource = {
      version: 1, executionId: this.ref("execution", raw.executionId, generation), trigger: raw.trigger,
      ...(raw.rpcId ? { rpcId: diagnosticsRpcReference(raw.rpcId, generation) } : {}),
      ...(raw.runId ? { runId: this.ref("run", raw.runId) } : {}),
      ...(raw.queueId ? { queueId: this.ref("queue", raw.queueId) } : {}),
      ...(raw.hostOperationId ? { hostOperationId: this.ref("operation", raw.hostOperationId) } : {}),
      ...(raw.causeExecutionId ? { causeExecutionId: this.ref("execution", raw.causeExecutionId, generation) } : {}),
      ...(raw.causeToolCallId ? { causeToolCallId: this.ref("tool", raw.causeToolCallId, generation) } : {}),
      ...(raw.jobId ? { jobId: this.ref("job", raw.jobId, generation) } : {}),
    };
    this.sources.set(raw, mapped);
    return mapped;
  }
  private cause(raw: OmpInputCause, generation: string): DiagnosticsInputCause {
    return {
      trigger: raw.trigger,
      ...(raw.rpcId ? { rpcId: diagnosticsRpcReference(raw.rpcId, generation) } : {}),
      ...(raw.runId ? { runId: this.ref("run", raw.runId) } : {}),
      ...(raw.queueId ? { queueId: this.ref("queue", raw.queueId) } : {}),
      ...(raw.hostOperationId ? { hostOperationId: this.ref("operation", raw.hostOperationId) } : {}),
      ...(raw.causeExecutionId ? { causeExecutionId: this.ref("execution", raw.causeExecutionId, generation) } : {}),
      ...(raw.causeToolCallId ? { causeToolCallId: this.ref("tool", raw.causeToolCallId, generation) } : {}),
      ...(raw.jobId ? { jobId: this.ref("job", raw.jobId, generation) } : {}),
    };
  }
  observe(observation: OmpProcessObservation): void {
    this.counters.frames++;
    const relevant = observation.failure || observation.frameType === "provenance" || observation.frameType === "message" || observation.frameType === "tool";
    if (!relevant) return;
    this.counters[observation.sourceStatus === "explicit" ? "explicit" : observation.sourceStatus === "invalid" ? "invalid" : "absent"]++;
    // No bind, hash, body construction or writer credit per delta.
    if (observation.phase === "update") return;
    const generation = observation.processGeneration;
    const scopeKey = `${observation.sessionId}:${generation}`;
    let scope = this.scopes.get(scopeKey);
    if (!scope) {
      if (this.scopes.size >= 128) { const oldest = this.scopes.keys().next().value; if (oldest !== undefined) this.scopes.delete(oldest); }
      scope = { sessionId: this.ref("session", observation.sessionId),
        processGeneration: this.ref("process", generation), sourceInstanceId: this.ref("process", generation) };
      this.scopes.set(scopeKey, scope);
    }
    const bound = this.recorder.bind({ ...scope, inputSeq: observation.inputSeq });
    const emit = <K extends DiagnosticsName>(name: K, fields: DiagnosticsFields[K]) => {
      if (bound.emit(name, fields).status !== "admitted") this.counters.rejected++;
    };
    const raw = observation.source;
    const toolRef = observation.toolCallId ? diagnosticsToolReference(observation.toolCallId, generation) : undefined;
    const invocationKey = toolRef ? `${scopeKey}:${raw?.executionId ?? 'no-source'}:${toolRef}` : undefined;
    if (invocationKey && observation.toolInvocation) {
      if (this.toolInvocations.size >= 512) {
        const oldest = this.toolInvocations.keys().next().value;
        if (oldest !== undefined) this.toolInvocations.delete(oldest);
      }
      this.toolInvocations.set(invocationKey, observation.toolInvocation);
    }
    const invocation = invocationKey ? this.toolInvocations.get(invocationKey) : undefined;
    if (invocationKey && observation.phase === 'end') this.toolInvocations.delete(invocationKey);
    if (observation.failure) {
      emit("runtime.failure", { ...observation.failure, outcome: "failed",
        ...(observation.failure.tool && invocation ? { tool: { ...observation.failure.tool, name: invocation.name, invocation } } : {}),
        ...(raw ? { source: this.source(raw, generation) } : {}),
        ...(observation.messageId ? { messageRef: diagnosticsMessageReference(observation.messageId, generation) } : {}),
        ...(toolRef ? { toolCallId: toolRef } : {}),
        ...(observation.rpcId ? { commandId: diagnosticsRpcReference(observation.rpcId, generation) } : {}) });
    }
    if (observation.frameType !== "provenance" && observation.frameType !== "message" && observation.frameType !== "tool") return;
    if (!raw) {
      emit("provenance.gap", { boundary: observation.frameType === "message" ? "message" : observation.frameType === "tool" ? "tool" : "provenance",
        reason: observation.sourceStatus === "invalid" ? "invalid" : "absent", count: 1 });
      return;
    }
    if (observation.gap) emit("provenance.gap", { boundary: "provenance", reason: observation.gap, count: observation.gapCount ?? 1 });
    const source = this.source(raw, generation);
    if (observation.frameType === "message" && observation.messageId && observation.phase) {
      const messageRef = this.ref("message", observation.messageId, generation);
      this.recordFeedbackRef(observation.sessionId, "messages", observation.messageId, messageRef, generation);
      emit("message.observed", { source, messageId: messageRef, phase: observation.phase });
    } else if (observation.frameType === "tool" && observation.toolCallId && toolRef && observation.phase) {
      this.recordFeedbackRef(observation.sessionId, "tools", observation.toolCallId, toolRef, generation);
      emit("tool.observed", { source, toolCallId: toolRef, phase: observation.phase });
    } else if (observation.frameType === "provenance") {
      const fact = observation.fact;
      if (!fact) { this.counters.invalidFacts++; emit("provenance.gap", { boundary: "provenance", reason: "invalid", count: 1 }); return; }
      if (fact.kind === "execution") emit("execution.observed", { source });
      else if (fact.kind === "input_consumed" && fact.messageId && fact.inputCause)
        emit("input.consumed", { source, messageId: this.ref("message", fact.messageId, generation), inputCause: this.cause(fact.inputCause, generation) });
      else if (fact.kind === "execution_input" && fact.inputCause && fact.messageId)
        emit("execution.input", { source, inputCause: this.cause(fact.inputCause, generation), messageId: this.ref("message", fact.messageId, generation) });
      else if (fact.kind === "execution_end" && fact.inputCount !== undefined && fact.inputCausesComplete !== undefined)
        emit("execution.ended", { source, inputCount: fact.inputCount, inputsComplete: fact.inputCausesComplete });
      else if (fact.kind === "history_append" && fact.messageId && fact.entryId && fact.nativeSessionId && fact.role) {
        const entryRef = this.ref("entry", fact.entryId, fact.nativeSessionId);
        this.recordEntryFeedbackRef(observation.sessionId, fact.entryId, entryRef, fact.nativeSessionId);
        emit("history.appended", { source, messageId: this.ref("message", fact.messageId, generation),
          entryId: entryRef, nativeSessionId: this.ref("native-session", fact.nativeSessionId), role: fact.role });
      } else {
        this.counters.invalidFacts++;
        emit("provenance.gap", { boundary: "provenance", reason: "invalid", count: 1 });
      }
    } else {
      this.counters.invalidFacts++;
      emit("provenance.gap", { boundary: observation.frameType === "message" ? "message" : "tool", reason: "invalid", count: 1 });
    }
  }
}
