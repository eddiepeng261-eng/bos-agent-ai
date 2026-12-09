import {
  emptyComputerDesktop,
  type ComputerDesktopCapability,
  type ComputerDesktopState,
  type ComputerControlPhase,
} from "../../shared/computer-use";
import {
  classifyDesktopCall,
  loadDesktopAuthorization,
  saveDesktopAuthorization,
  type CatalogWindow,
  type DesktopAuthorization,
} from "./desktop-authorization";

export { desktopAccessPath } from "./desktop-authorization";

type RunState = {
  runId: string;
  generation: number;
  phase: ComputerControlPhase;
  foregroundAllowed: boolean;
  appKey: string | null;
  appName: string | null;
  windowTitle: string | null;
  waitingReason: string | null;
  error: string | null;
  preview: { token: string; capturedAt: string; windowId: string | null } | null;
};
/** Main's single desktop owner record. One computer, one Agent at a time. */
export type DesktopOwner = {
  sessionId: string;
  runId: string;
  actorKey: string;
  processGeneration: string;
  generation: number;
  epoch: number;
};
type DesktopAcquireReason =
  | "denied"
  | "busy"
  | "user_control"
  | "stopped"
  | "disconnected"
  | "unavailable";
export type DesktopAcquireResult =
  | { ok: true; owner: DesktopOwner }
  | { ok: false; reason: DesktopAcquireReason };
/** Approval-time admission: the same checks, but no owner or lease is created. */
export type DesktopAdmitResult = { ok: true } | { ok: false; reason: DesktopAcquireReason };

/** Product authorization for desktop apps. Native execution stays behind the OMP gate. */
export class DesktopControl {
  private authorization: DesktopAuthorization;
  private authorizationSavePending = false;
  private loadError: string | null = null;
  private runs = new Map<string, RunState>();
  private lease: { sessionId: string; runId: string; releasing?: boolean } | null = null;
  private waiters = new Map<string, { runId: string; grant: () => void; cancel: () => void; promise: Promise<void> }>();
  private capabilities = new Map<string, ComputerDesktopCapability>();
  private permissionInteraction = false;
  private unconfirmed = new Map<string, { baseline: string | null; windowId: string | null }>();
  private readonly acceptedPlatform: boolean;
  private readonly owners = new Map<string, { actorKey: string; processGeneration: string; epoch: number }>();
  private epochSequence = 0;
  /** Main's own cleanup hook (preview): ownership loss never waits for the model. */
  private ownershipLost: ((sessionId: string) => void) | null = null;

  /**
   * `backend` decides which desktops may take the lease. The Cua Driver can
   * drive macOS, Windows and Linux; the legacy OMP native path was only ever
   * verified on macOS and Windows, so Linux stays closed there instead of
   * silently inheriting an unverified capability.
   */
  constructor(
    private readonly path: string,
    platform: NodeJS.Platform = process.platform,
    backend: "native" | "cua" = "native",
  ) {
    this.acceptedPlatform =
      backend === "cua"
        ? platform === "darwin" || platform === "win32" || platform === "linux"
        : platform === "darwin" || platform === "win32";
    const saved = loadDesktopAuthorization(path);
    this.authorization = saved.authorization;
    this.loadError = saved.error;
  }

  isEnabled(): boolean {
    return this.authorization === "allowed";
  }

  /** Registered once by the Cua backend; a failing listener never blocks a stop. */
  onOwnershipLost(listener: (sessionId: string) => void): void {
    this.ownershipLost = listener;
  }

  private notifyLost(sessionId: string): void {
    try {
      this.ownershipLost?.(sessionId);
    } catch {
      // Cleanup is best effort: a preview must never keep ownership alive.
    }
  }

  authorizationState(): DesktopAuthorization {
    return this.authorization;
  }

  setEnabled(enabled: boolean): void {
    const next = enabled ? "allowed" : "disabled";
    if (this.authorization === next && !this.authorizationSavePending) return;
    // Grant only after storage commits; revoke immediately even if storage fails.
    if (enabled) this.persist(next);
    this.authorization = next;
    if (!enabled) {
      for (const waiter of [...this.waiters.values()]) waiter.cancel();
      this.lease = null;
      const owned = [...this.owners.keys()];
      this.owners.clear();
      this.epochSequence += 1;
      for (const sessionId of owned) this.notifyLost(sessionId);
    }
    for (const run of this.runs.values()) {
      if (["stopping", "disconnected", "user_control"].includes(run.phase)) continue;
      run.phase = enabled ? "preparing" : "idle";
      run.foregroundAllowed = enabled;
      run.waitingReason = null;
    }
    if (!enabled) {
      this.authorizationSavePending = true;
      this.persist(next);
    }
    this.authorizationSavePending = false;
    this.loadError = null;
  }

  begin(sessionId: string, runId: string, generation: number): void {
    const previous = this.runs.get(sessionId);
    if (previous) this.end(sessionId, previous.runId);
    this.runs.set(sessionId, {
      runId,
      generation,
      phase: this.authorization !== "disabled" ? "preparing" : "idle",
      foregroundAllowed: this.isEnabled(),
      appKey: null,
      appName: null,
      windowTitle: null,
      waitingReason: null,
      error: null,
      preview: null,
    });
  }

  acquire(sessionId: string, signal?: AbortSignal): Promise<void> {
    const run = this.runs.get(sessionId);
    if (!this.isEnabled() || !run || ["idle", "stopping", "disconnected", "user_control"].includes(run.phase) || signal?.aborted)
      return Promise.reject(new Error("电脑控制请求已取消。"));
    if (this.lease?.sessionId === sessionId && this.lease.runId === run.runId && !this.lease.releasing) {
      run.phase = "observing";
      return Promise.resolve();
    }
    const pending = this.waiters.get(sessionId);
    if (pending) return pending.promise;
    const grant = () => {
      this.lease = { sessionId, runId: run.runId };
      run.phase = "observing";
      run.waitingReason = null;
    };
    if (!this.lease) {
      grant();
      return Promise.resolve();
    }
    run.phase = "waiting_resource";
    run.waitingReason = "另一个任务正在控制这台电脑。";
    const deferred = Promise.withResolvers<void>();
    const cleanup = () => {
      signal?.removeEventListener("abort", cancel);
      this.waiters.delete(sessionId);
    };
    const cancel = () => {
      cleanup();
      if (run.phase === "waiting_resource") {
        run.phase = "preparing";
        run.waitingReason = null;
      }
      deferred.reject(new Error("电脑控制请求已取消。"));
    };
    this.waiters.set(sessionId, {
      runId: run.runId, promise: deferred.promise, cancel,
      grant: () => { cleanup(); grant(); deferred.resolve(); },
    });
    signal?.addEventListener("abort", cancel, { once: true });
    return deferred.promise;
  }

  end(sessionId: string, runId: string): void {
    const run = this.runs.get(sessionId);
    if (run && run.runId !== runId) return;
    this.waiters.get(sessionId)?.cancel();
    this.runs.delete(sessionId);
    this.capabilities.delete(sessionId);
    this.unconfirmed.delete(sessionId);
    const owned = this.owners.delete(sessionId);
    if (owned) this.notifyLost(sessionId);
    if (this.lease?.sessionId === sessionId && this.lease.runId === runId) {
      this.lease = null;
      this.waiters.values().next().value?.grant();
    }
  }

  /**
   * Shared, side-effect-free preconditions for both approval-time admission and
   * execution-time acquisition. `actor` is optional because an approval card
   * may arrive before the process identity of the eventual tool call is known;
   * `tryAcquire` always supplies it and re-checks the exact owner identity.
   */
  private admission(
    sessionId: string,
    runId: string,
    actor?: { actorKey: string; processGeneration: string },
  ): DesktopAcquireReason | null {
    if (!this.acceptedPlatform) return "unavailable";
    if (!this.isEnabled()) return "denied";
    if (this.permissionInteraction) return "user_control";
    const run = this.runs.get(sessionId);
    if (!run || run.runId !== runId) return "denied";
    if (run.phase === "user_control") return "user_control";
    if (run.phase === "stopping") return "stopped";
    if (run.phase === "disconnected") return "disconnected";
    if (run.phase === "idle") return "unavailable";
    const lease = this.lease;
    if (lease && (lease.sessionId !== sessionId || lease.runId !== runId)) return "busy";
    if (actor && lease) {
      const current = this.owners.get(sessionId);
      // A child or another entry inside the same session never inherits ownership.
      if (current && (current.actorKey !== actor.actorKey || current.processGeneration !== actor.processGeneration))
        return "busy";
    }
    return null;
  }

  /**
   * Approval-time busy check. OMP can send its approval request before the
   * tool executes; if another Agent owns the desktop this must reject without
   * creating a waiting card, and without claiming the lease for this run.
   */
  admit(
    sessionId: string,
    runId: string,
    actor?: { actorKey: string; processGeneration: string },
  ): DesktopAdmitResult {
    const reason = this.admission(sessionId, runId, actor);
    return reason ? { ok: false, reason } : { ok: true };
  }

  /**
   * Atomic owner acquisition for the Cua path. No promise, no waiter, no queue:
   * another Agent is told immediately and its request is never replayed.
   */
  tryAcquire(input: {
    sessionId: string;
    runId: string;
    generation: number;
    actorKey: string;
    processGeneration: string;
  }): DesktopAcquireResult {
    const denied = this.admission(input.sessionId, input.runId, input);
    if (denied) return { ok: false, reason: denied };
    const run = this.runs.get(input.sessionId)!;
    const lease = this.lease;
    const current = this.owners.get(input.sessionId);
    let owner: { actorKey: string; processGeneration: string; epoch: number };
    if (!lease || !current) {
      this.epochSequence += 1;
      owner = { actorKey: input.actorKey, processGeneration: input.processGeneration, epoch: this.epochSequence };
      this.owners.set(input.sessionId, owner);
      this.lease = { sessionId: input.sessionId, runId: input.runId };
    } else {
      owner = current;
    }
    run.phase = "observing";
    run.waitingReason = null;
    run.foregroundAllowed = this.isEnabled();
    return {
      ok: true,
      owner: {
        sessionId: input.sessionId,
        runId: input.runId,
        actorKey: owner.actorKey,
        processGeneration: owner.processGeneration,
        generation: input.generation,
        epoch: owner.epoch,
      },
    };
  }

  owner(sessionId: string, runId?: string): DesktopOwner | null {
    const run = this.runs.get(sessionId);
    const current = this.owners.get(sessionId);
    if (!run || !current || (runId && run.runId !== runId)) return null;
    if (this.lease?.sessionId !== sessionId || this.lease.runId !== run.runId) return null;
    return {
      sessionId,
      runId: run.runId,
      actorKey: current.actorKey,
      processGeneration: current.processGeneration,
      generation: run.generation,
      epoch: current.epoch,
    };
  }

  /** Confirm the driver session ended before the desktop becomes available again. */
  releaseConfirmed(sessionId: string, runId: string, epoch: number): boolean {
    const current = this.owners.get(sessionId);
    const run = this.runs.get(sessionId);
    if (!current || current.epoch !== epoch) return false;
    if (!run || run.runId !== runId) return false;
    this.owners.delete(sessionId);
    if (this.lease?.sessionId === sessionId && this.lease.runId === runId) this.lease = null;
    if (["observing", "acting"].includes(run.phase)) run.phase = "preparing";
    run.foregroundAllowed = false;
    this.notifyLost(sessionId);
    return true;
  }

  /** Ownership, target and capture facts changed: old references are void. */
  invalidateOwner(sessionId: string): void {
    const current = this.owners.get(sessionId);
    if (!current) return;
    this.epochSequence += 1;
    current.epoch = this.epochSequence;
  }

  /** Release an observed operation before the model's next decision, preserving its run and refs. */
  async release(sessionId: string, runId: string, acknowledge: () => Promise<void>): Promise<boolean> {
    const lease = this.lease;
    if (lease?.sessionId !== sessionId || lease.runId !== runId || lease.releasing) return false;
    lease.releasing = true;
    const run = this.runs.get(sessionId);
    if (run?.runId === runId && ["observing", "acting"].includes(run.phase)) run.phase = "preparing";
    // Hold the desktop until the old transport has lost its input capability.
    // A new call from the same owner queues behind this release too.
    await acknowledge();
    if (this.lease !== lease) return false;
    this.lease = null;
    this.waiters.values().next().value?.grant();
    return true;
  }

  takeover(sessionId: string): void {
    const run = this.runs.get(sessionId);
    if (!run) return;
    run.phase = "user_control";
    this.waiters.get(sessionId)?.cancel();
    run.foregroundAllowed = false;
    run.waitingReason = null;
    // The user now controls the screen: every observation and preview is void.
    this.invalidateOwner(sessionId);
    this.notifyLost(sessionId);
  }

  resume(sessionId: string): void {
    const run = this.runs.get(sessionId);
    if (!run || run.phase !== "user_control") return;
    run.generation += 1;
    run.phase = this.lease?.sessionId === sessionId ? "observing" : "preparing";
    run.foregroundAllowed = this.isEnabled();
    run.waitingReason = null;
    // Explicit resume starts a new ownership segment; old captures never apply.
    this.invalidateOwner(sessionId);
    this.notifyLost(sessionId);
  }

  stop(sessionId: string): void {
    const run = this.runs.get(sessionId);
    if (!run) return;
    run.phase = "stopping";
    this.waiters.get(sessionId)?.cancel();
    run.foregroundAllowed = false;
  }

  disconnect(sessionId: string, message: string): void {
    const run = this.runs.get(sessionId);
    if (!run) return;
    run.phase = "disconnected";
    this.waiters.get(sessionId)?.cancel();
    run.foregroundAllowed = false;
    run.error = message;
  }

  noteError(sessionId: string, message: string | null): void {
    const run = this.runs.get(sessionId);
    if (run && run.phase !== "disconnected") run.error = message;
  }

  noteCapabilities(sessionId: string, value: ComputerDesktopCapability | null): void {
    if (value) this.capabilities.set(sessionId, value);
    else this.capabilities.delete(sessionId);
  }

  /** System UI must not race an active native input or a new acquisition. */
  beginSystemPermissionSetup(): void {
    if (this.lease || this.owners.size || this.permissionInteraction)
      throw new Error("请先停止当前电脑操作，再设置系统权限。");
    this.setPermissionInteraction(true);
  }

  setPermissionInteraction(active: boolean): void {
    this.permissionInteraction = active;
    if (active) {
      this.lease = null;
      for (const run of this.runs.values()) {
        if (["observing", "acting"].includes(run.phase)) {
          run.phase = "preparing";
          run.generation += 1;
        }
      }
    } else if (!this.lease) this.waiters.values().next().value?.grant();
  }

  waitForPermissions(sessionId: string): void {
    const run = this.runs.get(sessionId);
    if (!run) return;
    run.phase = "waiting_permission";
    run.waitingReason = "需要设置电脑控制权限。";
    this.waiters.get(sessionId)?.cancel();
    if (this.lease?.sessionId === sessionId) {
      this.lease = null;
      this.waiters.values().next().value?.grant();
    }
  }

  permissionsReady(sessionId: string): void {
    const run = this.runs.get(sessionId);
    if (run?.phase !== "waiting_permission") return;
    run.phase = "preparing";
    run.foregroundAllowed = this.isEnabled();
    // Old screenshots, window catalog and AX references are no longer current.
    run.generation += 1;
    run.waitingReason = null;
  }

  noteUnconfirmed(sessionId: string): void {
    if (!this.runs.has(sessionId) || this.unconfirmed.has(sessionId)) return;
    const preview = this.runs.get(sessionId)?.preview;
    this.unconfirmed.set(sessionId, { baseline: preview?.token ?? null, windowId: preview?.windowId ?? null });
  }

  notePreview(sessionId: string, runId: string, token: string | null, capturedAt: string | null, windowId: string | null): void {
    const run = this.runs.get(sessionId);
    if (!run || run.runId !== runId || run.preview?.token === token) return;
    run.preview = token && capturedAt ? { token, capturedAt, windowId } : null;
    const mark = this.unconfirmed.get(sessionId);
    if (token && mark?.windowId && mark.windowId === windowId && token !== mark.baseline)
      this.unconfirmed.delete(sessionId);
  }

  noteTarget(sessionId: string, appKey: string | null, appName: string | null, title: string | null): void {
    const run = this.runs.get(sessionId);
    if (!run) return;
    run.appKey = appKey;
    run.appName = appName;
    run.windowTitle = title;
  }

  projection(sessionId: string | null): ComputerDesktopState {
    const run = sessionId ? this.runs.get(sessionId) : undefined;
    return {
      ...emptyComputerDesktop(),
      enabled: this.isEnabled(),
      acceptedPlatform: this.acceptedPlatform,
      phase: run?.phase ?? "idle",
      appKey: run?.appKey ?? null,
      appName: run?.appName ?? null,
      windowTitle: run?.windowTitle ?? null,
      foregroundAllowed: run?.foregroundAllowed === true,
      waitingReason: run?.waitingReason ?? null,
      actionResult: sessionId && this.unconfirmed.has(sessionId) ? "unknown" : null,
      capabilities: sessionId ? this.capabilities.get(sessionId) ?? null : null,
      previewToken: run?.preview?.token ?? null,
      previewAt: run?.preview?.capturedAt ?? null,
      error: run?.error ?? this.loadError,
    };
  }

  context(sessionId: string) {
    const run = this.runs.get(sessionId);
    const active = this.isEnabled() && run && run.phase !== "idle" && run.phase !== "stopping" && run.phase !== "disconnected";
    const input =
      active === true &&
      run?.phase !== "user_control" &&
      run?.phase !== "waiting_user" &&
      run?.phase !== "waiting_resource" &&
      run?.phase !== "waiting_permission" &&
      !this.permissionInteraction &&
      this.lease?.sessionId === sessionId && !this.lease.releasing;
    return {
      enabled:
        this.isEnabled() &&
        this.acceptedPlatform &&
        !!run &&
        run.phase !== "user_control" &&
        run.phase !== "stopping" &&
        run.phase !== "disconnected" &&
        run.phase !== "idle",
      sessionId,
      acceptedPlatform: this.acceptedPlatform,
      runId: run?.runId ?? null,
      generation: run?.generation ?? 0,
      phase: run?.phase ?? "idle",
      inputAllowed: input,
      observeAllowed:
        active === true &&
        run?.phase !== "user_control" &&
        run?.phase !== "waiting_permission" &&
        run?.phase !== "waiting_user",
      foregroundAllowed: run?.foregroundAllowed === true && input,
      authorization: this.authorization,
      authorized: this.isEnabled(),
    };
  }

  classify(
    _sessionId: string,
    params: unknown,
    catalog: CatalogWindow[],
  ): { kind: "allow" | "authorization" | "reject"; appKey: string | null; appName: string | null; message: string } {
    return classifyDesktopCall(this.authorization, this.acceptedPlatform, params, catalog);
  }

  private persist(authorization: DesktopAuthorization): void {
    try {
      saveDesktopAuthorization(this.path, authorization);
    } catch (error) {
      if (error instanceof Error) this.loadError = error.message;
      throw error;
    }
  }
}
