import { DiagnosticsError, isDiagnosticsId, type DiagnosticsFields } from './diagnostics.js';

function integer(value: unknown): boolean { return Number.isSafeInteger(value) && Number(value) >= 0; }
function keys(value: Record<string, unknown>, allowed: string[]): void {
  if (Object.keys(value).some(key => !allowed.includes(key))) throw new DiagnosticsError('invalid');
}
export interface ComputerOperationFields {
  readonly operationRef: string;
  readonly toolCallId?: string;
  readonly operation: 'apps.list' | 'apps.open' | 'observe' | 'windows' | 'window' | 'capabilities' | 'screenshot' | 'ax' | 'find' | 'ref' | 'click' | 'doubleClick' | 'move' | 'drag' | 'scroll' | 'type' | 'press' | 'raise' | 'value' | 'bounds' | 'attributes' | 'actions' | 'parent' | 'children' | 'setValue' | 'perform' | 'focus' | 'run' | 'close' | 'other';
  readonly phase: 'prepare' | 'execute' | 'probe';
  readonly outcome: 'returned' | 'failed' | 'cancelled' | 'unknown';
  readonly startedAt: number;
  readonly durationMs: number;
  readonly droppedCount: number;
}
const operations = new Set(['apps.list', 'apps.open', 'observe', 'windows', 'window', 'capabilities', 'screenshot', 'ax', 'find', 'ref', 'click', 'doubleClick', 'move', 'drag', 'scroll', 'type', 'press', 'raise', 'value', 'bounds', 'attributes', 'actions', 'parent', 'children', 'setValue', 'perform', 'focus', 'run', 'close', 'other']);
export function validateComputerOperation(value: Record<string, unknown>): void {
  keys(value, ['operationRef', 'toolCallId', 'operation', 'phase', 'outcome', 'startedAt', 'durationMs', 'droppedCount']);
  if (!isDiagnosticsId(value.operationRef) || (value.toolCallId !== undefined && !isDiagnosticsId(value.toolCallId)) ||
      !operations.has(value.operation as string) || !['prepare', 'execute', 'probe'].includes(value.phase as string) ||
      !['returned', 'failed', 'cancelled', 'unknown'].includes(value.outcome as string) ||
      !integer(value.startedAt) || !integer(value.durationMs) || !integer(value.droppedCount)) throw new DiagnosticsError('invalid');
}
export function encodeComputerOperation(fields: ComputerOperationFields): Record<string, unknown> {
  return { operationRef: fields.operationRef, ...(fields.toolCallId ? { toolCallId: fields.toolCallId } : {}),
    operation: fields.operation, phase: fields.phase, outcome: fields.outcome,
    startedAt: fields.startedAt, durationMs: fields.durationMs, droppedCount: fields.droppedCount };
}
export function validateObjectProgress(value: Record<string, unknown>): void {
      keys(value, ['kind', 'objectRef', 'phase', 'stage', 'outcome', 'updateCount', 'textCodeUnits', 'argsCodeUnits', 'outputCodeUnits', 'firstInputSeq', 'lastInputSeq', 'reason']);
      if (!['message', 'tool', 'subagent'].includes(value.kind as string) ||
        !['start', 'update', 'end', 'gap'].includes(value.phase as string) ||
        (value.phase !== 'gap' && !isDiagnosticsId(value.objectRef)) ||
        (value.objectRef !== undefined && !isDiagnosticsId(value.objectRef)) ||
        !['unknown', 'succeeded', 'failed', 'cancelled', 'process_lost'].includes(value.outcome as string) ||
        !integer(value.updateCount) ||
        ['textCodeUnits', 'argsCodeUnits', 'outputCodeUnits', 'firstInputSeq', 'lastInputSeq'].some(key => value[key] !== undefined && !integer(value[key])) ||
        (value.firstInputSeq !== undefined && value.lastInputSeq !== undefined && (value.firstInputSeq as number) > (value.lastInputSeq as number)) ||
        (value.stage !== undefined && !['thinking_start', 'thinking_delta', 'thinking_end', 'started', 'pending', 'running', 'completed', 'failed', 'aborted'].includes(value.stage as string)) ||
        (value.reason !== undefined && !['absent', 'mapping_missing', 'limit', 'disposed'].includes(value.reason as string))) throw new DiagnosticsError('invalid');
}
export function encodeObjectProgress(fields: DiagnosticsFields['object.progress']): DiagnosticsFields['object.progress'] {
      const f = fields as DiagnosticsFields['object.progress'];
      return { kind: f.kind, ...(f.objectRef ? { objectRef: f.objectRef } : {}), phase: f.phase,
        ...(f.stage ? { stage: f.stage } : {}), outcome: f.outcome, updateCount: f.updateCount,
        ...(f.textCodeUnits !== undefined ? { textCodeUnits: f.textCodeUnits } : {}),
        ...(f.argsCodeUnits !== undefined ? { argsCodeUnits: f.argsCodeUnits } : {}),
        ...(f.outputCodeUnits !== undefined ? { outputCodeUnits: f.outputCodeUnits } : {}),
        ...(f.firstInputSeq !== undefined ? { firstInputSeq: f.firstInputSeq } : {}),
        ...(f.lastInputSeq !== undefined ? { lastInputSeq: f.lastInputSeq } : {}),
        ...(f.reason ? { reason: f.reason } : {}) };
}

export interface DiagnosticLiveSample {
  readonly sessionId: string;
  readonly sessionRef: string;
  readonly status: 'active' | 'inactive' | 'unavailable';
  readonly processGenerationRef: string | null;
  readonly sampleAt: number;
  readonly isReady: boolean;
  readonly isStopping: boolean;
  readonly isExited: boolean;
  readonly activeUiRequestsCount: number;
  readonly registeredToolsCount?: number;
  readonly totalMessagesCount?: number;
  readonly subagentsCount?: number;
  readonly issues?: readonly string[];
}
export function validateDiagnosticLiveSample(value: unknown): asserts value is DiagnosticLiveSample {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new DiagnosticsError("invalid");
  const sample = value as Record<string, unknown>;
  keys(sample, ['sessionId', 'sessionRef', 'status', 'processGenerationRef', 'sampleAt', 'isReady', 'isStopping', 'isExited', 'activeUiRequestsCount', 'registeredToolsCount', 'totalMessagesCount', 'subagentsCount', 'issues']);
  if (!isDiagnosticsId(sample.sessionId) || !isDiagnosticsId(sample.sessionRef) ||
    !['active', 'inactive', 'unavailable'].includes(sample.status as string) ||
    (sample.processGenerationRef !== null && !isDiagnosticsId(sample.processGenerationRef)) ||
    !integer(sample.sampleAt) || typeof sample.isReady !== 'boolean' || typeof sample.isStopping !== 'boolean' ||
    typeof sample.isExited !== 'boolean' || !integer(sample.activeUiRequestsCount) ||
    (sample.registeredToolsCount !== undefined && !integer(sample.registeredToolsCount)) ||
    (sample.totalMessagesCount !== undefined && !integer(sample.totalMessagesCount)) ||
    (sample.subagentsCount !== undefined && !integer(sample.subagentsCount)) ||
    (sample.issues !== undefined && (!Array.isArray(sample.issues) || sample.issues.some((issue) => typeof issue !== 'string')))) {
    throw new DiagnosticsError('invalid');
  }
}
