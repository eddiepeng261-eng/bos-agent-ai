import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

// Diagnostics only: bounded metadata, no params/results retained in the ring.
const active = new AsyncLocalStorage();
const outcomes = new WeakMap();
const records = [];
const producerId = randomUUID();
let sequence = 0;
let droppedCount = 0;
const operations = new Set(['apps.list', 'apps.open', 'observe', 'windows', 'window', 'capabilities', 'screenshot', 'ax', 'find', 'ref', 'click', 'doubleClick', 'move', 'drag', 'scroll', 'type', 'press', 'raise', 'value', 'bounds', 'attributes', 'actions', 'parent', 'children', 'setValue', 'perform', 'focus', 'run', 'close']);
function record(scope, phase, startedAt, started, outcome) {
  try {
    if (!scope.runId) return;
    if (records.length === 128) { records.shift(); droppedCount++; }
    records.push({ ...scope, sequence: ++sequence, phase, startedAt,
      durationMs: Math.max(0, Math.round(performance.now() - started)), outcome });
  } catch { /* Diagnostics cannot affect computer execution. */ }
}
export function computerTimings() {
  return { producerId, records: records.map(item => ({ ...item })), droppedCount };
}
export function noteComputerResult(params, result) {
  if (params && typeof params === 'object') outcomes.set(params, result?.isError === true ? 'failed' : 'returned');
}
export function timeComputerEntry(enter, context) {
  return async function timedEntry(session, params, callContext) {
    const current = context();
    const method = params?.action === 'run' || params?.action === 'close' ? params.action : params?.chain?.at(-1)?.method;
    const scope = { operationId: randomUUID(), operation: operations.has(method) ? method : 'other',
      runId: current?.runId ?? null, generation: current?.generation ?? 0,
      ...(typeof callContext?.toolCallId === 'string' ? { toolCallId: callContext.toolCallId } : {}) };
    const startedAt = Date.now(), started = performance.now();
    let guard;
    try {
      guard = await active.run(scope, () => enter(session, params, callContext));
    } catch (error) {
      record(scope, 'prepare', startedAt, started, callContext?.signal?.aborted ? 'cancelled' : 'failed');
      throw error;
    }
    record(scope, 'prepare', startedAt, started, 'returned');
    const executionAt = Date.now(), execution = performance.now();
    let finished = false;
    return { ...guard, finish() {
      if (finished) return;
      finished = true;
      // No note() means the guarded executor threw before returning a result.
      record(scope, 'execute', executionAt, execution,
        outcomes.get(params) ?? (guard.signal?.aborted ? 'cancelled' : 'failed'));
      outcomes.delete(params);
      return guard.finish();
    } };
  };
}
export function timeComputerProbe(probe) {
  return async function timedProbe(...args) {
    const scope = active.getStore();
    if (!scope) return probe(...args);
    const startedAt = Date.now(), started = performance.now();
    try {
      const result = await probe(...args);
      record(scope, 'probe', startedAt, started, result?.available === false ? 'failed' : 'returned');
      return result;
    } catch (error) {
      record(scope, 'probe', startedAt, started, args[0]?.aborted ? 'cancelled' : 'failed');
      throw error;
    }
  };
}
