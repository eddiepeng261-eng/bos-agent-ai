import { randomUUID } from "node:crypto";
import type { AgentState, AppEvent } from "../../shared/agent";
import type { ScheduledTask, ScheduledRun } from "../../shared/scheduled";
import {
  MAX_UNREAD,
  MAX_FINISHED_IDENTITIES,
  emptyNotificationSnapshot,
  emptyNotificationPresence,
  notificationCommandSchema,
  type NotificationTarget,
  type NotificationUnread,
  type NotificationCommand,
  type NotificationResult,
  type NotificationWindowState,
  type ScheduledNotificationPolicy,
} from "../../shared/notifications";
import { NotificationStore } from "./store";
import { WaitingNotification } from "./waiting";
import { notificationContent, type NoticeContent } from "./content";
import {
  NativeNotificationDelivery,
  type NoticeTarget,
  type NotificationBackend,
} from "./native-delivery";
import type { DeviceAuthorizationTarget } from "../../shared/device-authorization-notification";
export type { SystemNotice, NotificationBackend } from "./native-delivery";
import {
  foregroundSession,
  isTargetVisible,
  shouldSendSystemNotice,
  shouldNotifyRun,
  unreadEntry,
  type WaitingNoticeKind,
} from "./policy";

export type AgentNotificationObservation = {
  state: AgentState;
  source:
    | "begin"
    | "runtime"
    | "maintenance"
    | "history"
    | "interaction"
    | "publish";
  published: boolean;
  finalReplyText?: string;
  interrupted?: boolean;
  failureReason?: "process_failure";
};
export type ScheduledNotificationCommit = {
  task: ScheduledTask;
  run: ScheduledRun;
  policy: ScheduledNotificationPolicy;
  reason: "finished" | "startupInterrupted";
  /** The run's final failure pushed the task over its streak limit and paused it. */
  autoPaused?: boolean;
  changed?: boolean;
  /** Scheduler-owned dispatch fact; absent on historical/startup recovery records. */
  executionStarted?: boolean;
};
export interface NotificationHost {
  windowState(): NotificationWindowState;
  isSessionOwned(id: string): Promise<boolean>;
  markSessionUnread?(id: string, mark: 0 | 1, isCurrent: () => boolean): void;
  stopSessionUnread?(): void;
  isScheduledRunOwned(taskId: string, runId: string): Promise<boolean>;
  sessionTitle(id: string): Promise<string>;
  locale(): Promise<"zh-CN" | "en-US">;
  restoreWindow(): void;
  emit(event: AppEvent): void;
  log(
    code: string,
    identity: { sessionId?: string; taskId?: string; runId?: string },
  ): void;
}
export interface NotificationClock {
  now(): number;
  setTimeout(task: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}
type Tracking = {
  state: AgentState;
  target: Extract<NotificationTarget, { kind: "session" }> | null;
  scheduled: boolean;
  published: boolean;
  preview: string;
  waiting: WaitingNotification | null;
  terminal: boolean;
};
const realClock: NotificationClock = {
  now: Date.now,
  setTimeout: (job, delay) => setTimeout(job, delay),
  clearTimeout: (handle) =>
    clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export class NotificationService {
  private readonly store: NotificationStore;
  private snapshot = emptyNotificationSnapshot();
  private presence = emptyNotificationPresence();
  private presenceVersion = 0;
  private viewing: string | null = null;
  private readonly sessions = new Map<string, Tracking>();
  private readonly scheduled = new Map<
    string,
    { taskId: string; runId: string }
  >();
  private readonly finished = new Set<string>();
  private readonly delivery: NativeNotificationDelivery;
  private pending: Promise<void> = Promise.resolve();
  private disposed = false;
  private corrupt = false;
  private deliveryEpoch = 0;
  private pendingDisables = 0;
  constructor(
    hostRoot: string,
    backend: NotificationBackend,
    private readonly host: NotificationHost,
    private readonly clock: NotificationClock = realClock,
  ) {
    this.store = new NotificationStore(hostRoot);
    this.delivery = new NativeNotificationDelivery(
      backend,
      (activation) => {
        this.snapshot.pendingActivation = activation;
        try {
          this.host.restoreWindow();
        } catch {
          this.error("send_failed");
        }
        this.changed();
        this.publishActivation();
      },
      () => this.error("send_failed"),
    );
  }
  async initialize(baseline: AgentState[]): Promise<void> {
    try {
      const loaded = await this.store.load();
      this.snapshot.preferences = loaded.state.preferences;
      this.snapshot.unread = loaded.state.unread;
      this.corrupt = loaded.error === "store_corrupt";
      this.snapshot.lastError = loaded.error;
    } catch {
      this.snapshot.lastError = "store_failed";
      this.corrupt = true;
    }
    this.snapshot.support = this.corrupt
      ? "unavailable"
      : this.delivery.supported()
        ? "supported"
        : "unsupported";
    for (const state of baseline)
      this.observeAgent({ state, source: "history", published: true });
    await this.reconcileTargets();
  }
  private changed() {
    this.snapshot.revision++;
    try {
      this.host.emit({ type: "notificationsChanged" });
    } catch {
      /* UI delivery is best effort. */
    }
  }
  private error(code: "store_failed" | "send_failed") {
    if (!this.corrupt) this.snapshot.lastError = code;
    try {
      this.host.log(code, {});
    } catch {}
    this.changed();
  }
  private enqueue(job: () => Promise<void>) {
    this.pending = this.pending
      .then(async () => {
        if (!this.disposed) await job();
      })
      .catch(() => {
        this.error("store_failed");
      });
  }
  observeAgent(observation: AgentNotificationObservation): void {
    if (this.disposed || !observation.state.sessionId) return;
    try {
      this.observe(observation);
    } catch {
      this.error("store_failed");
    }
  }
  private observe(o: AgentNotificationObservation) {
    const state = o.state,
      id = state.sessionId!;
    let track = this.sessions.get(id);
    if (
      track &&
      (state.generation < track.state.generation ||
        (state.generation === track.state.generation &&
          state.sequence < track.state.sequence))
    )
      return;
    const prompt =
      state.busy && state.runId && state.finalReplyReceived !== null;
    if (
      !track ||
      (prompt &&
        (track.target?.runId !== state.runId ||
          track.target.generation !== state.generation))
    ) {
      track?.waiting?.dispose();
      track = {
        state,
        target: prompt
          ? {
              kind: "session",
              sessionId: id,
              generation: state.generation,
              runId: state.runId!,
            }
          : null,
        scheduled: this.scheduled.has(id),
        published: o.published,
        preview: "",
        waiting: null,
        terminal: false,
      };
      this.sessions.set(id, track);
      const current = track;
      if (track.target) {
        track.waiting = new WaitingNotification(track.target, this.clock, {
          current: () =>
            this.sessions.get(id) === current &&
            current.target &&
            !current.terminal &&
            current.state.status === "waiting_input"
              ? { requests: current.state.ui, published: current.published }
              : null,
          enqueue: (job) => this.enqueue(job),
          send: (target, kind, valid, active) =>
            this.send(target, kind, valid, { active }),
          closeWhere: (predicate) => this.delivery.closeWhere(predicate),
        });
      }
    }
    track.state = state;
    track.published = o.published;
    if (o.finalReplyText !== undefined) track.preview = o.finalReplyText;
    if (o.source === "maintenance" || o.source === "history") {
      if (!prompt) track.target = null;
      track.waiting?.update(false);
      this.updateWaiting();
      return;
    }
    track.waiting?.update();
    this.updateWaiting();
    if (state.busy || !track.target || track.terminal) return;
    if (state.status === "stopped" || state.status === "idle") {
      track.terminal = true;
      return;
    }
    if (state.status !== "settled" && state.status !== "failed") return;
    track.terminal = true;
    const key = `session:${id}:${track.target.generation}:${track.target.runId}`;
    if (this.finished.has(key)) return;
    this.remember(key);
    if (track.scheduled) return;
    const target = track.target,
      kind =
        state.status === "settled"
          ? "completed"
          : o.interrupted
            ? "interrupted"
            : "failed",
      preview = track.preview;
    this.enqueue(async () => {
      this.markSessionUnread(id, 1);
      await this.addUnread(target, kind);
      await this.send(
        target,
        kind,
        () =>
          this.sessions.get(id) === track &&
          track!.state.generation === target.generation,
        { preview, errorCode: o.failureReason },
      );
    });
  }
  private remember(key: string) {
    this.finished.add(key);
    while (this.finished.size > MAX_FINISHED_IDENTITIES)
      this.finished.delete(this.finished.values().next().value!);
  }
  private updateWaiting() {
    const waiting = [...this.sessions.values()]
      .filter(
        (t) =>
          t.published &&
          t.target &&
          !t.terminal &&
          t.state.status === "waiting_input" &&
          t.state.ui.length,
      )
      .map((t) => ({
        target: t.target!,
        requestIds: t.state.ui.map((r) => r.id).slice(-500),
      }));
    if (JSON.stringify(waiting) !== JSON.stringify(this.snapshot.waiting)) {
      this.snapshot.waiting = waiting;
      this.changed();
    }
  }
  private async addUnread(
    target: NotificationTarget,
    kind: NotificationUnread["kind"],
    commit?: ScheduledNotificationCommit,
  ) {
    if (isTargetVisible(target, this.presence, this.host.windowState())) return;
    this.snapshot.unread = [
      ...this.snapshot.unread,
      unreadEntry(target, kind, new Date(this.clock.now()).toISOString(), commit),
    ].slice(-MAX_UNREAD);
    await this.saveUnread();
    this.changed();
  }
  private async saveUnread() {
    try {
      await this.store.update((previous) => ({
        ...previous,
        unread: this.snapshot.unread,
      }));
    } catch {
      this.error("store_failed");
    }
  }
  private async owns(target: NoticeTarget) {
    if (target.kind === "deviceAuthorization") return true;
    return target.kind === "session"
      ? this.host.isSessionOwned(target.sessionId)
      : this.host.isScheduledRunOwned(target.taskId, target.runId);
  }
  private async send(
    target: NoticeTarget,
    kind: WaitingNoticeKind | NotificationUnread["kind"],
    valid: () => boolean,
    input: NoticeContent & { active?: () => boolean } = {},
  ): Promise<boolean> {
    const epoch = this.deliveryEpoch;
    if (
      this.disposed ||
      this.pendingDisables > 0 ||
      this.corrupt ||
      !valid() ||
      !shouldSendSystemNotice(
        this.snapshot.preferences,
        this.host.windowState(),
      ) ||
      !this.delivery.supported()
    )
      return false;
    if (!(await this.owns(target))) return false;
    const title =
      input.name ??
      (target.kind !== "deviceAuthorization" && target.sessionId
        ? await this.host.sessionTitle(target.sessionId)
        : "");
    const language = await this.host.locale();
    if (!(await this.owns(target))) return false;
    if (
      this.disposed ||
      epoch !== this.deliveryEpoch ||
      this.pendingDisables > 0 ||
      this.corrupt ||
      !valid() ||
      (target.kind !== "deviceAuthorization" &&
        isTargetVisible(target, this.presence, this.host.windowState())) ||
      !shouldSendSystemNotice(
        this.snapshot.preferences,
        this.host.windowState(),
      )
    )
      return false;
    const anchor = target.kind === "session" && target.requestId
      ? this.sessions.get(target.sessionId)?.state.ui.find((request) => request.id === target.requestId)
      : undefined;
    const requests = target.kind === "session" ? this.sessions.get(target.sessionId)?.state.ui : undefined;
    const copy = notificationContent(target, kind, title, language, this.snapshot.preferences, {
      ...input, request: anchor, otherRequests: Math.max(0, (requests?.length ?? 1) - 1),
    });
    this.delivery.show(
      {
        ...copy,
        id: randomUUID(),
        silent: !this.snapshot.preferences.sound,
        activation: { id: randomUUID(), destination: target },
      },
      target,
      input.active,
    );
    return true;
  }
  notifyDeviceAuthorization(
    target: DeviceAuthorizationTarget,
    valid: () => boolean,
    name = "",
  ): void {
    this.enqueue(async () => {
      await this.send(target, "waiting", valid, { active: valid, name });
    });
  }
  clearDeviceAuthorizations(
    valid: (target: DeviceAuthorizationTarget) => boolean,
  ): void {
    this.delivery.closeWhere(
      (target) => target.kind === "deviceAuthorization" && !valid(target),
    );
    const target = this.snapshot.pendingActivation?.destination;
    if (target?.kind === "deviceAuthorization" && !valid(target)) {
      this.snapshot.pendingActivation = null;
      this.changed();
    }
  }
  private publishActivation() {
    if (this.presence.ready && this.snapshot.pendingActivation)
      try {
        this.host.emit({
          type: "notificationActivated",
          activationId: this.snapshot.pendingActivation.id,
        });
      } catch {}
  }
  registerScheduledSession(
    sessionId: string,
    taskId: string,
    runId: string,
  ): void {
    this.scheduled.set(sessionId, { taskId, runId });
  }
  releaseScheduledSession(sessionId: string, runId: string): void {
    if (this.scheduled.get(sessionId)?.runId === runId)
      this.scheduled.delete(sessionId);
  }
  observeScheduled(commit: ScheduledNotificationCommit): void {
    if (
      this.disposed ||
      !["succeeded", "failed", "interrupted"].includes(commit.run.status)
    )
      return;
    const { task, run, policy, reason } = commit,
      key = `scheduled:${run.id}`;
    if (this.finished.has(key)) return;
    this.remember(key);
    const target: NotificationTarget = {
        kind: "scheduledRun",
        taskId: task.id,
        runId: run.id,
        sessionId: run.sessionId,
      },
      kind =
        run.status === "succeeded"
          ? "completed"
          : run.status === "interrupted"
            ? "interrupted"
            : "failed";
    this.enqueue(async () => {
      await this.addUnread(target, kind, commit);
      if (
        reason === "finished" &&
        shouldNotifyRun(policy, kind, commit.changed === true)
      )
        await this.send(
          target,
          kind,
          () => true,
          { preview: run.output ?? undefined, name: task.name, autoPaused: commit.autoPaused, errorCode: run.errorCode },
        );
    });
  }
  rendererUnavailable(): void {
    this.presenceVersion++;
    this.presence = emptyNotificationPresence();
    this.viewing = null;
  }
  onWindowStateChanged(): void {
    if (this.disposed) return;
    this.syncViewedSession();
    for (const track of this.sessions.values()) track.waiting?.update();
    this.enqueue(() => this.clearVisible());
  }
  private markSessionUnread(id: string, mark: 0 | 1) {
    const current = () => !this.disposed &&
      (foregroundSession(this.presence, this.host.windowState()) === id) === (mark === 0);
    if (current()) this.host.markSessionUnread?.(id, mark, current);
  }
  private syncViewedSession() {
    const id = foregroundSession(this.presence, this.host.windowState());
    if (id === this.viewing) return;
    this.viewing = id;
    if (id) this.markSessionUnread(id, 0);
  }
  private async clearVisible() {
    const filtered = this.snapshot.unread.filter(
      (e) => !isTargetVisible(e.target, this.presence, this.host.windowState()),
    );
    if (filtered.length !== this.snapshot.unread.length) {
      this.snapshot.unread = filtered;
      await this.saveUnread();
      this.changed();
    }
  }
  async reconcileTargets(): Promise<void> {
    await this.pending;
    const entries = this.snapshot.unread,
      alive = await Promise.all(
        entries.map((e) => this.owns(e.target).catch(() => true)),
      ),
      dead = new Set(entries.filter((_, i) => !alive[i]).map((e) => e.id));
    if (dead.size) {
      this.enqueue(async () => {
        this.snapshot.unread = this.snapshot.unread.filter(
          (e) => !dead.has(e.id),
        );
        await this.saveUnread();
        this.changed();
      });
    }
    for (const [id, track] of this.sessions)
      if (!(await this.host.isSessionOwned(id).catch(() => true))) {
        track.waiting?.dispose();
        this.sessions.delete(id);
        this.scheduled.delete(id);
      }
    await this.delivery.reconcile((target) => this.owns(target));
    this.updateWaiting();
    await this.pending;
  }
  async execute(raw: NotificationCommand): Promise<NotificationResult> {
    const command = notificationCommandSchema.parse(raw);
    const presenceVersion =
      command.action === "setPresence" ? ++this.presenceVersion : null;
    const disabling =
      command.action === "setPreferences" && (!command.preferences.enabled ||
        (this.snapshot.preferences.details && !command.preferences.details) ||
        (this.snapshot.preferences.preview && !command.preferences.preview));
    // Opt-outs invalidate pending delivery immediately; failed saves keep persisted preferences.
    if (disabling) {
      this.deliveryEpoch++;
      this.pendingDisables++;
    }
    if (presenceVersion === null) await this.pending;
    let operation: NotificationResult["operation"];
    if (command.action === "setPreferences") {
      this.enqueue(async () => {
        try {
          const saved = await this.store.update((s) => ({
            ...s,
            preferences: command.preferences,
          }));
          this.snapshot.preferences = saved.preferences;
          this.changed();
        } catch {
          operation = { status: "failed" };
          this.error("store_failed");
        } finally {
          if (disabling) this.pendingDisables--;
        }
      });
    } else if (command.action === "setPresence") {
      if (presenceVersion === this.presenceVersion && !this.disposed) {
        const owned =
          (!command.presence.sessionId ||
            (await this.host.isSessionOwned(command.presence.sessionId))) &&
          (!command.presence.scheduledRun ||
            (await this.host.isScheduledRunOwned(
              command.presence.scheduledRun.taskId,
              command.presence.scheduledRun.runId,
            )));
        if (presenceVersion === this.presenceVersion && !this.disposed) {
          if (!owned) throw new Error("Notification target is unavailable");
          this.presence = command.presence;
          this.syncViewedSession();
          this.enqueue(() => this.clearVisible());
          this.publishActivation();
        }
      }
    } else if (command.action === "markSeen") {
      const ids = new Set(command.entryIds);
      this.enqueue(async () => {
        this.snapshot.unread = this.snapshot.unread.filter(
          (e) => !ids.has(e.id),
        );
        await this.saveUnread();
        this.changed();
      });
    } else if (command.action === "ackActivation") {
      if (this.snapshot.pendingActivation?.id === command.activationId) {
        this.snapshot.pendingActivation = null;
        this.changed();
      }
    } else if (command.action === "test") {
      if (this.corrupt) operation = { status: "failed" };
      else if (!this.delivery.supported())
        operation = { status: "unsupported" };
      else {
        const language = await this.host.locale();
        const ok = this.delivery.show(
          {
            id: randomUUID(),
            title: "Bosagent",
            body:
              language === "zh-CN"
                ? "桌面通知测试。"
                : "Desktop notification test.",
            silent: !this.snapshot.preferences.sound,
            activation: {
              id: randomUUID(),
              destination: { kind: "notificationSettings" },
            },
          },
          null,
        );
        operation = { status: ok ? "submitted" : "failed" };
      }
    }
    await this.pending;
    return {
      snapshot: structuredClone(this.snapshot),
      ...(operation ? { operation } : {}),
    };
  }
  dispose(): void {
    this.presenceVersion++;
    this.disposed = true;
    this.host.stopSessionUnread?.();
    for (const track of this.sessions.values()) track.waiting?.dispose();
    this.delivery.dispose();
    this.scheduled.clear();
  }
}
