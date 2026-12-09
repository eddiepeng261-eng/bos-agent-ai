import type { BosagentRuntimeEvent } from "../../transport/omp-event-projector.js";
import type { OmpRuntimeOrigin } from "../../shared/omp-provenance.js";

type RuntimeEventListener = (event: BosagentRuntimeEvent) => void;
export type RuntimeEventProjector = (event: BosagentRuntimeEvent) => void | Promise<void>;
export type RuntimeEventSubscription = (() => void) & { drain?: () => Promise<void> };
const pendingDeliveries = new WeakMap<RuntimeEventListener, Set<Promise<void>>>();

/** Unsubscribe fences new frames; drain finishes frames accepted before it. */
export function subscribeRuntimeEvents(
  listeners: Set<RuntimeEventListener>, listener: RuntimeEventListener,
): RuntimeEventSubscription {
  listeners.add(listener);
  return Object.assign(() => { listeners.delete(listener); }, {
    drain: async () => { await Promise.all([...(pendingDeliveries.get(listener) ?? [])]); },
  });
}

/** A host terminal carries its real process and last observed input watermark,
 * not the last frame's possibly unrelated execution/run attribution. */
export function runtimeInterruption(
  sessionId: string, reason: "user_stop" | "process_failure", origin?: OmpRuntimeOrigin, message?: string,
): BosagentRuntimeEvent {
  return { sessionId, type: "runtime.status", status: "interrupted", reason,
    ...(message ? { message } : {}),
    ...(origin ? { origin: { processGeneration: origin.processGeneration, inputSeq: origin.inputSeq } } : {}) };
}


export function publishRuntimeEventDetached(
  event: BosagentRuntimeEvent,
  project?: RuntimeEventProjector,
): void {
  try {
    void Promise.resolve(project?.(event)).catch(() => undefined);
  } catch {
    /* A runtime observer cannot break OMP teardown. */
  }
}

/** Keep assistant SDK mirrors behind the desktop projection while isolating listeners. */
export function deliverRuntimeEvent(
  event: BosagentRuntimeEvent,
  listeners: ReadonlySet<RuntimeEventListener>,
  project?: RuntimeEventProjector,
): void {
  // An accepted fact belongs to the subscriptions present at receipt, not to
  // a replacement subscription installed while its projection was pending.
  const targets = [...listeners];
  const notify = () => {
    for (const listener of targets) {
      try { listener(event); } catch { /* Observer isolation. */ }
    }
  };
  const assistantText = event.type === "runtime.message" && event.role === "assistant" && event.text.length > 0;
  const terminal = event.type === "runtime.settled" ||
    (event.type === "runtime.status" && event.status === "interrupted") ||
    (event.type === "runtime.prompt-result" && (
      ((event.status === "error" || event.status === "aborted") && event.sessionSettled !== false) ||
      event.sessionSettled === true ||
      (event.status === "completed" && event.agentInvoked === false)));
  try {
    const projection = project?.(event);
    if (projection && typeof projection.then === "function") {
      if (assistantText || terminal) {
        const delivered = projection.then(notify, assistantText ? () => undefined : notify);
        for (const listener of targets) {
          const pending = pendingDeliveries.get(listener) ?? new Set<Promise<void>>();
          pending.add(delivered);
          pendingDeliveries.set(listener, pending);
          void delivered.then(() => {
            pending.delete(delivered);
            if (!pending.size) pendingDeliveries.delete(listener);
          });
        }
      } else {
        void projection.catch(() => undefined);
        notify();
      }
    } else notify();
  } catch {
    if (!assistantText) notify();
  }
}
