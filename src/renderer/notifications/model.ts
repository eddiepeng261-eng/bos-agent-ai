import { subscribeWithSelector } from "zustand/middleware";
import { createStore } from "zustand/vanilla";
import type { Mutate, StoreApi } from "zustand/vanilla";
import { emptyNotificationSnapshot } from "../../shared/notifications";
import type { NotificationSnapshot, NotificationTarget, NotificationUnread, NotificationWaiting, NotificationActivation } from "../../shared/notifications";

export type NotificationTargetView = Readonly<NotificationTarget>;
export type NotificationUnreadView = Readonly<Omit<NotificationUnread, "target">> & { readonly target: NotificationTargetView };
export type NotificationWaitingView = Readonly<Omit<NotificationWaiting, "target" | "requestIds">> & {
  readonly target: Readonly<NotificationWaiting["target"]>;
  readonly requestIds: readonly string[];
};
export type NotificationActivationView = Readonly<Omit<NotificationActivation, "destination">> & {
  readonly destination: Readonly<NotificationActivation["destination"]>;
};
export type NotificationProjection = Readonly<Omit<NotificationSnapshot, "preferences" | "unread" | "waiting" | "pendingActivation">> & {
  readonly preferences: Readonly<NotificationSnapshot["preferences"]>;
  readonly unread: readonly NotificationUnreadView[];
  readonly waiting: readonly NotificationWaitingView[];
  readonly pendingActivation: NotificationActivationView | null;
};
export type NotificationStateStore = Pick<
  Mutate<StoreApi<NotificationProjection>, [["zustand/subscribeWithSelector", never]]>,
  "getState" | "getInitialState" | "subscribe"
>;

function sameTarget(a: NotificationTargetView, b: NotificationTargetView): boolean {
  if (a.kind === "session" && b.kind === "session")
    return a.sessionId === b.sessionId && a.generation === b.generation && a.runId === b.runId && a.requestId === b.requestId;
  return a.kind === "scheduledRun" && b.kind === "scheduledRun" && a.taskId === b.taskId && a.runId === b.runId && a.sessionId === b.sessionId;
}

/** Main owns notification facts; this model only publishes its versioned view. */
export class NotificationModel {
  private readonly store = createStore<NotificationProjection>()(
    subscribeWithSelector((): NotificationProjection => emptyNotificationSnapshot()),
  );
  readonly stateStore: NotificationStateStore = this.store;

  applySnapshot(snapshot: NotificationProjection): void {
    const previous = this.store.getState();
    if (snapshot.revision < previous.revision) return;
    const preferences =
      snapshot.preferences.enabled === previous.preferences.enabled &&
      snapshot.preferences.sound === previous.preferences.sound &&
      snapshot.preferences.details === previous.preferences.details &&
      snapshot.preferences.preview === previous.preferences.preview
        ? previous.preferences
        : snapshot.preferences;
    // Main assigns a fresh ID to each immutable activation destination.
    const pendingActivation = snapshot.pendingActivation?.id === previous.pendingActivation?.id
      ? previous.pendingActivation : snapshot.pendingActivation;
    const unread = snapshot.unread.map((entry) => {
      const old = previous.unread.find((item) => item.id === entry.id);
      return old && old.kind === entry.kind && old.occurredAt === entry.occurredAt && sameTarget(old.target, entry.target) ? old : entry;
    });
    const waiting = snapshot.waiting.map((entry) => {
      const old = previous.waiting.find((item) => sameTarget(item.target, entry.target));
      return old && old.requestIds.length === entry.requestIds.length && old.requestIds.every((id, index) => id === entry.requestIds[index]) ? old : entry;
    });
    this.store.setState({ ...snapshot, preferences, pendingActivation,
      unread: unread.length === previous.unread.length && unread.every((entry, index) => entry === previous.unread[index]) ? previous.unread : unread,
      waiting: waiting.length === previous.waiting.length && waiting.every((entry, index) => entry === previous.waiting[index]) ? previous.waiting : waiting,
    }, true);
  }
}
