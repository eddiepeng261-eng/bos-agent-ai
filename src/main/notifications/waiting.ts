import type { UiRequest } from "../../shared/agent";
import {
  WAITING_DELAY_MS,
  type NotificationTarget,
} from "../../shared/notifications";
import type { NoticeTarget } from "./native-delivery";
import type { NotificationClock } from "./service";
import type { WaitingNoticeKind } from "./policy";
import { isApprovalRequest } from "./request-copy";

type SessionTarget = Extract<NotificationTarget, { kind: "session" }>;
type PendingInput = { requests: readonly UiRequest[]; published: boolean };
type WaitingPorts = {
  current(): PendingInput | null;
  enqueue(job: () => Promise<void>): void;
  send(
    target: SessionTarget,
    kind: WaitingNoticeKind,
    valid: () => boolean,
    active: () => boolean,
  ): Promise<boolean>;
  closeWhere(predicate: (target: NoticeTarget) => boolean): void;
};

function noticeKind(requests: readonly UiRequest[]): WaitingNoticeKind {
  const approvals = requests.filter(
    isApprovalRequest,
  );
  if (approvals.length === requests.length) return "approval";
  return approvals.length ? "waiting" : "question";
}

/** Debounce and retire one run's input notices against the live Main projection. */
export class WaitingNotification {
  private timer?: unknown;
  private readonly notified = new Map<string, string>();
  private disposed = false;
  constructor(
    private readonly target: SessionTarget,
    private readonly clock: NotificationClock,
    private readonly ports: WaitingPorts,
  ) {}
  private requests(): readonly UiRequest[] {
    return this.disposed ? [] : (this.ports.current()?.requests ?? []);
  }
  update(eligible = true): void {
    const requests = this.requests();
    const requestIds = new Set(requests.map((request) => request.id));
    // A coalesced notice covers several requests but opens only its anchor.
    // If that anchor is resolved, the remaining requests need a new target.
    for (const [id, anchor] of this.notified) {
      if (!requestIds.has(anchor)) this.notified.delete(id);
    }
    this.ports.closeWhere(
      (target) =>
        target.kind === "session" &&
        target.sessionId === this.target.sessionId &&
        target.generation === this.target.generation &&
        target.runId === this.target.runId &&
        target.requestId !== undefined &&
        !requests.some((request) => request.id === target.requestId),
    );
    if (
      !eligible ||
      !this.ports.current()?.published ||
      !requests.some((request) => !this.notified.has(request.id))
    ) {
      this.cancel();
      return;
    }
    if (this.timer !== undefined) return;
    this.timer = this.clock.setTimeout(() => {
      this.timer = undefined;
      this.ports.enqueue(async () => {
        const batch = this.requests().filter(
          (request) => !this.notified.has(request.id),
        );
        if (!batch.length) return;
        const requestId = batch[0].id;
        // Delivery eligibility and click validity differ: remembering a delivery
        // must not invalidate its click while the same request is still pending.
        const active = () =>
          this.requests().some((request) => request.id === requestId);
        const valid = () =>
          active() &&
          Boolean(this.ports.current()?.published) &&
          !this.notified.has(requestId);
        const attempted = await this.ports.send(
          { ...this.target, requestId },
          noticeKind(batch),
          valid,
          active,
        );
        if (attempted) {
          batch.forEach((request) => this.notified.set(request.id, requestId));
          this.update();
        }
      });
    }, WAITING_DELAY_MS);
  }
  cancel(): void {
    if (this.timer !== undefined) this.clock.clearTimeout(this.timer);
    this.timer = undefined;
  }
  dispose(): void {
    this.disposed = true;
    this.update(false);
  }
}
