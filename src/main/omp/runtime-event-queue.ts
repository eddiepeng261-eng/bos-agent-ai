import { randomUUID } from "node:crypto";
import type { DiagnosticsFields } from "../../shared/diagnostics.js";

type QueueObservation = DiagnosticsFields["host.event_queue"];
export type EventQueueDiagnosticsObserver = (observation: QueueObservation) => void;

/** Preserve root event order through projection failures and native teardown. */
export function enqueueOmpRuntimeEvent(
  queues: Map<string, Promise<void>>,
  root: string,
  apply: () => Promise<void>,
  fail: (error: unknown) => Promise<void>,
  diagnostics?: { observer?: EventQueueDiagnosticsObserver; eventRef?: string },
  rejectAfterRecovery = false,
): Promise<void> {
  const eventRef = diagnostics?.observer ? diagnostics.eventRef ?? randomUUID() : "";
  const enqueuedAt = diagnostics?.observer ? Date.now() : 0;
  const report = diagnostics?.observer ? (stage: QueueObservation["stage"], outcome: QueueObservation["outcome"], queueDurationMs?: number, reasonCode?: QueueObservation["reasonCode"]) => {
    try { diagnostics.observer?.({ eventRef, stage, outcome, ...(queueDurationMs !== undefined ? { queueDurationMs } : {}), ...(reasonCode ? { reasonCode } : {}) }); }
    catch { /* diagnostic isolation */ }
  } : undefined;
  report?.('enqueued', 'succeeded');
  const previous = queues.get(root) ?? Promise.resolve();
  const operation = previous.catch(() => undefined).then(async () => {
    const queueDurationMs = report ? Date.now() - enqueuedAt : undefined;
    report?.('start', 'succeeded', queueDurationMs);
    try {
      await apply();
      report?.('apply_succeeded', 'succeeded');
    } catch (err) {
      report?.('apply_failed', 'failed', undefined, 'apply_error');
      throw err;
    }
  }).catch(async (error: unknown) => {
    try {
      await fail(error);
      report?.('recovered', 'succeeded');
    } catch (failErr) {
      report?.('dropped', 'failed', undefined, 'fail_handler_failed');
      throw failErr;
    }
    if (rejectAfterRecovery) throw error;
  });
  queues.set(root, operation);
  const cleanup = () => { if (queues.get(root) === operation) queues.delete(root); };
  void operation.then(cleanup, cleanup);
  return operation;
}
