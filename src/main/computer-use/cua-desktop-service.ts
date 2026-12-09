import {
  cuaComputerParamsSchema,
  type CuaComputerParams,
  type CuaResult,
  type CuaValue,
} from "../../shared/cua-computer";
import type { BrowserArtifactStore } from "./artifacts";
import { CuaDriverClient, CuaDriverFault, cuaSessionLabel, cuaSessionLabels, type DriverReply } from "./cua-driver";
import { CuaAppDirectory } from "./cua-app-directory";
import { CuaObservations } from "./cua-observations";
import { CuaForegroundAccess, requestsForeground } from "./cua-foreground";
import { activateCuaWindow } from "./cua-window-activation";
import type { CuaDiagnostics } from "./cua-diagnostics";
import { runCuaSequence } from "./cua-sequence";
import { CuaCapture } from "./cua-capture";
import { acquireCode, CUA_IN_FLIGHT_MESSAGE, failure, isFailure, rejectCuaApproval } from "./cua-result";
import type { DesktopControl, DesktopOwner } from "./desktop-host";
import type { CuaApprovalDecision, DesktopCallContext, DesktopPreviewHost } from "./cua-desktop-contract";

export type { CuaApprovalDecision, DesktopCallContext, DesktopPreviewHost } from "./cua-desktop-contract";

/**
 * Phase-1 desktop backend: discovery, observation, input and artifacts behind
 * the single `DesktopControl` owner. It never owns consent or a second owner.
 */
export class CuaDesktopService {
  private readonly observations: CuaObservations;
  private readonly foreground = new CuaForegroundAccess();
  private readonly nativeBatches = new Set<string>();
  private readonly inFlight = new Set<string>();
  private readonly catalog: CuaAppDirectory;
  private disposed = false;
  private readonly capture: CuaCapture;

  constructor(
    private readonly options: {
      driver: CuaDriverClient;
      control: DesktopControl;
      artifacts: BrowserArtifactStore;
      trace?: CuaDiagnostics;
    },
  ) {
    this.catalog = new CuaAppDirectory(options.driver);
    this.capture = new CuaCapture(options.driver, options.artifacts, this.catalog);
    this.observations = new CuaObservations(options.driver, this.catalog, this.capture, owner => this.stillOwner(owner));
  }

  /**
   * The preview service is assembled after this service, so the host is set
   * once at wiring time. Without it the `preview` action stays unsupported.
   */
  setPreviewHost(host: DesktopPreviewHost): void {
    this.previewHost = host;
  }

  private previewHost: DesktopPreviewHost | null = null;

  /** Native target for a verified ref; preview uses it without an Agent action. */
  resolveTarget(targetRef: string): { pid: number; windowId: bigint } | null {
    const target = this.catalog.windows.get(targetRef);
    return target ? { pid: target.pid, windowId: target.windowId } : null;
  }

  primaryDisplay(): { displayRef: string; width: number; height: number } | null {
    return this.capture.primaryDisplay();
  }

  /** Desktop is available for the same server process; used by the preview too. */
  driver(): CuaDriverClient {
    return this.options.driver;
  }

  /**
   * Classify the exact Cua call before OMP shows an approval card. This is a
   * read-only admission check: it never claims the desktop or starts a Driver
   * session, so a denied approval cannot leave an idle Agent owning the lease.
   */
  authorize(
    sessionId: string,
    runId: string,
    raw: unknown,
    actor?: { actorKey: string; processGeneration: string },
  ): CuaApprovalDecision {
    const parsed = cuaComputerParamsSchema.safeParse(raw);
    if (!parsed.success)
      return rejectCuaApproval("INVALID_REQUEST");
    // A host with no interactive desktop cannot drive anything. Refusing here
    // keeps the user from approving a card that could never succeed, and the
    // answer is the real limit rather than a generic Driver failure.
    if (!this.options.driver.sessionState().interactive)
      return rejectCuaApproval("DESKTOP_UNAVAILABLE");
    const admitted = this.options.control.admit(sessionId, runId, actor);
    if (admitted.ok) {
      if (requestsForeground(parsed.data) && "targetRef" in parsed.data) {
        const owner = this.options.control.owner(sessionId, runId);
        if (!owner || !this.catalog.windows.has(parsed.data.targetRef))
          return rejectCuaApproval("TARGET_CLOSED");
        if (!this.foreground.allowed(owner, parsed.data.targetRef))
          return { kind: "foreground", appKey: null, appName: null, message: "允许本次任务操作此窗口，并按需将它保持在前台。停止、接管或关闭 Computer Use 后许可失效。" };
      }
      return { kind: "allow", appKey: null, appName: null, message: "" };
    }
    if (admitted.reason === "denied" && this.options.control.authorizationState() === "unasked")
      return {
        kind: "authorization",
        appKey: null,
        appName: null,
        message: "允许 Computer Use 查看屏幕并操作桌面应用。此授权会保存，可随时在设置中关闭。",
      };
    return rejectCuaApproval(acquireCode(admitted.reason));
  }

  /** Called only by Main's manual approval responder, never by the tool bridge. */
  approveForeground(ctx: DesktopCallContext, raw: unknown): void {
    const input = cuaComputerParamsSchema.parse(raw);
    if (!requestsForeground(input) || !("targetRef" in input) || !this.catalog.windows.has(input.targetRef) ||
        !this.options.control.admit(ctx.sessionId, ctx.runId, ctx).ok)
      throw new CuaDriverFault("UNAUTHORIZED");
    this.foreground.approve(ctx, this.options.control.owner(ctx.sessionId, ctx.runId), input.targetRef);
    const trace = this.options.trace;
    trace?.withOwner(ctx, () => trace.event("foreground_consent", "approved"));
  }

  async execute(
    ctx: DesktopCallContext,
    input: CuaComputerParams,
    signal: AbortSignal,
  ): Promise<CuaResult> {
    return this.options.trace ? this.options.trace.within(ctx, () => this.executeRun(ctx, input, signal)) : this.executeRun(ctx, input, signal);
  }

  private async executeRun(ctx: DesktopCallContext, input: CuaComputerParams, signal: AbortSignal): Promise<CuaResult> {
    if (this.disposed) return failure("DRIVER_ERROR");
    const key = `${ctx.sessionId}:${ctx.runId}`;
    if (this.inFlight.has(key)) return failure("COMPUTER_BUSY", "not_executed", CUA_IN_FLIGHT_MESSAGE);
    this.inFlight.add(key);
    let owner: DesktopOwner | null = null;
    let connected = false;
    try {
      if (ctx.mode !== "agent") return failure("MODE_DENIED");
      const acquired = this.options.control.tryAcquire(ctx);
      if (!acquired.ok) return failure(acquireCode(acquired.reason));
      owner = acquired.owner;
      if (this.options.trace) await this.options.trace.connect(() => this.options.driver.connect(signal));
      else await this.options.driver.connect(signal);
      connected = true;
      const output = await this.dispatch(owner, ctx.toolCallId, input, signal).catch(async error => {
        if (!(error instanceof CuaDriverFault) || error.code !== "DRIVER_DISCONNECTED") throw error;
        this.observations.clearFor(acquired.owner.sessionId, acquired.owner.epoch);
        if (signal.aborted || !this.stillOwner(acquired.owner) || (input.action !== "list_apps" && input.action !== "list_windows")) throw error;
        const recovery = AbortSignal.any([signal, AbortSignal.timeout(5_000)]);
        const reconnect = () => this.options.driver.connect(recovery, true);
        try {
          await (this.options.trace ? this.options.trace.connect(reconnect) : reconnect());
        } catch (failure) {
          if (signal.aborted) throw new CuaDriverFault("CANCELLED");
          throw recovery.aborted ? error : failure;
        }
        if (!this.stillOwner(acquired.owner)) throw new CuaDriverFault("STALE_EPOCH");
        return this.dispatch(acquired.owner, ctx.toolCallId, input, signal);
      });
      if (isFailure(output)) {
        if (!output.ok && output.error.code === "DRIVER_DISCONNECTED") this.observations.clearFor(owner.sessionId, owner.epoch);
        return output;
      }
      // A confirmed release ends this ownership on purpose; every other action
      // must still be inside the same owner segment.
      if (input.action !== "release" && !this.stillOwner(owner))
        return failure("STALE_EPOCH", "unknown", undefined, output.kind === "observation" ? output.steps : undefined);
      if (!signal.aborted && output.kind === "observation") {
        // Preview is best-effort and never changes the desktop action outcome.
        try { this.capture.showObserved(owner, output.targetRef, this.previewHost); } catch { /* preview unavailable */ }
      }
      return { ok: true, value: output };
    } catch (error) {
      // No Driver session or GUI work exists when the initial connection fails.
      // Do not leave a fresh owner blocking every other Agent in that case.
      if (owner && !connected)
        this.options.control.releaseConfirmed(owner.sessionId, owner.runId, owner.epoch);
      if (signal.aborted && !(error instanceof CuaDriverFault))
        return failure("CANCELLED", input.action === "act" || input.action === "act_sequence" || input.action === "open_app" ? "unknown" : "not_executed");
      return this.toFailure(error, input);
    } finally {
      this.inFlight.delete(key);
    }
  }

  /** Stop the current ownership segment. Unconfirmed stops stay blocking. */
  stop(sessionId: string, runId: string, epoch: number): Promise<{ confirmed: boolean }> {
    return this.stopDriverForRun(sessionId, runId, epoch);
  }

  private async stopDriverForRun(sessionId: string, runId: string, epoch: number, recoverySignal?: AbortSignal): Promise<{ confirmed: boolean }> {
    const owner = this.options.control.owner(sessionId, runId);
    // Runs which never used Cua, and stale cleanup for an older owner, have no
    // Driver session to revoke and must not disconnect the current owner.
    if (!owner || owner.epoch !== epoch) return { confirmed: true };
    const recovering = recoverySignal && !recoverySignal.aborted;
    this.previewHost?.finish(sessionId);
    if (recovering) this.observations.clearFor(sessionId, epoch);
    else this.forgetObservations(sessionId, epoch);
    const stop = async () => {
      const result = this.nativeBatches.has(sessionId) ? await this.options.driver.stopOwnedService() : await this.options.driver.endOwnedSession(cuaSessionLabels(sessionId, runId));
      this.options.trace?.event(recovering ? "batch_recovery" : "stop", result.confirmed ? "confirmed" : "unconfirmed");
      return result;
    };
    const result = await (this.options.trace ? this.options.trace.withOwner(owner, stop) : stop());
    if (recovering) {
      // Native cleanup invalidates snapshots. Only the same active segment
      // may keep the window grants, including its existing recovery limits.
      if (!this.stillOwner(owner) || (result.confirmed && !recoverySignal.aborted)) return result;
      this.foreground.clear(sessionId);
    }
    if (result.confirmed && this.options.control.releaseConfirmed(sessionId, runId, epoch))
      return { confirmed: true };
    // The revoke could not be proven. Only the daemon this application started
    // may be stopped, by its exact socket and pid; the run stays blocked.
    await this.options.driver.stopOwnedService();
    this.options.control.disconnect(sessionId, "电脑控制停止未确认，需重新配置后重试。");
    return { confirmed: false };
  }

  async takeover(sessionId: string): Promise<{ confirmed: boolean }> {
    const owner = this.options.control.owner(sessionId);
    this.previewHost?.finish(sessionId);
    this.forgetObservations(sessionId, null);
    // Main normally set user_control before calling this hook. Do not bump the
    // owner epoch a second time; the direct test/entry path still applies it.
    if (this.options.control.context(sessionId).phase !== "user_control")
      this.options.control.takeover(sessionId);
    if (!owner) return { confirmed: true };
    const result = this.nativeBatches.has(sessionId)
      ? await this.options.driver.stopOwnedService()
      : await this.options.driver.endOwnedSession(cuaSessionLabels(owner.sessionId, owner.runId));
    if (result.confirmed) return { confirmed: true };
    await this.options.driver.stopOwnedService();
    this.options.control.disconnect(sessionId, "电脑控制接管未确认，需重新配置后重试。");
    return { confirmed: false };
  }

  resume(sessionId: string): void {
    this.previewHost?.finish(sessionId);
    this.forgetObservations(sessionId, null);
    this.options.control.resume(sessionId);
  }

  /** Adopt images Main received from the tool event; never saves a call twice. */
  adoptToolImages(
    sessionId: string,
    callId: string,
    images: Array<{ mimeType: "image/png" | "image/jpeg" | "image/webp"; data: string }>,
  ): string | null {
    const owner = this.options.control.owner(sessionId);
    return owner && callId ? this.capture.adoptToolImages(owner, callId, images) : null;
  }

  async dispose(): Promise<{ confirmed: boolean }> {
    if (this.disposed) return { confirmed: true };
    this.disposed = true;
    this.observations.clear();
    return this.options.driver.disposeOwnedService();
  }

  private stillOwner(owner: DesktopOwner): boolean {
    return this.options.control.owner(owner.sessionId, owner.runId)?.epoch === owner.epoch;
  }

  private label(owner: DesktopOwner): string {
    return cuaSessionLabel(owner.sessionId, owner.runId);
  }

  /** Drop references when their owning segment ends. */
  private forgetObservations(sessionId: string, epoch: number | null): void {
    this.foreground.clear(sessionId);
    this.observations.clearFor(sessionId, epoch);
  }

  private async dispatch(
    owner: DesktopOwner,
    callId: string,
    input: CuaComputerParams,
    signal: AbortSignal,
  ): Promise<CuaValue | CuaResult> {
    const refusal = this.foreground.inputRefusal(owner, input);
    if (refusal) return refusal;
    const foreground = requestsForeground(input);
    if (!foreground && "targetRef" in input && typeof input.targetRef === "string" && this.observations.health.blocked(owner, input.targetRef))
      // A window the Driver can still reach in the foreground is not a dead end;
      // say which route remains instead of telling the user to restore it.
      return this.observations.health.foregroundRoute(owner, input.targetRef)
        ? failure("ACTIVATION_BLOCKED", "not_executed", "This window has no background route. Ask the user to approve a foreground action, or restore the target; no input was sent.")
        : failure("ACTIVATION_BLOCKED", "not_executed", "Repeated unresolved window; stop this GUI branch. Restore the target, refresh list_windows and observe only after new state is reported; no input was sent.");
    switch (input.action) {
      case "list_apps":
        return this.catalog.listApps(signal);
      case "list_windows": {
        const offscreen = new Set([...this.catalog.windows.values()].filter(window => window.onScreen === false).map(window => window.targetRef));
        const listed = await this.catalog.listWindows(input.appRef, signal, input.observeApp);
        if (!signal.aborted && this.stillOwner(owner) && "kind" in listed && listed.kind === "windows") {
          for (const item of listed.items)
            if (offscreen.has(item.targetRef) && this.catalog.windows.get(item.targetRef)?.onScreen === true &&
                this.observations.health.clearTarget(owner, item.targetRef)) this.options.trace?.event("window_visibility", "visible");
          if (input.observeApp && !listed.truncated && listed.items.length === 1 &&
              !this.observations.health.blocked(owner, listed.items[0]!.targetRef))
            return this.observe(owner, callId, listed.items[0]!.targetRef, undefined, signal);
          if (input.observeApp && listed.items.length > 1)
            return this.observations.inspectCandidates(owner, listed, signal);
        }
        return listed;
      }
      case "list_displays":
        return this.capture.listDisplays(owner, signal);
      case "open_app":
        return this.catalog.openApp(input.appRef, this.label(owner), signal);
      case "observe":
        return this.observe(owner, callId, input.targetRef, input.query, signal);
      case "act":
      case "act_sequence": {
        const observation = this.observations.get(input.observationId);
        if (input.action === "act_sequence" &&
            (input.checkpoints || input.gestures.some(gesture => gesture.expect || gesture.expectText !== undefined || gesture.expectNew)))
          this.nativeBatches.add(owner.sessionId);
        try { return await runCuaSequence({
          input,
          observation,
          target: this.catalog.windows.get(input.targetRef),
          epoch: owner.epoch,
          driverSession: this.label(owner),
          delivery: foreground ? "foreground" : "background",
          driver: this.options.driver,
          signal,
          stillOwner: () => this.stillOwner(owner),
          forget: () => this.observations.consume(input.observationId),
          observe: (reply, recovery) => this.observe(owner, callId, input.targetRef, recovery ? undefined : observation?.query, recovery ?? signal, reply),
          cancel: () => this.stopDriverForRun(owner.sessionId, owner.runId, owner.epoch, signal),
          diagnostic: (reason, counts) => this.options.trace?.batch(reason, counts),
          ...(foreground ? { recoverForeground: prepare => this.foreground.recover(owner, input.targetRef, () => activateCuaWindow({
            driver: this.options.driver, target: this.catalog.windows.get(input.targetRef)!,
            session: this.label(owner), signal, stillOwner: () => this.stillOwner(owner), trace: this.options.trace,
          }), prepare) } : {}),
        }); } finally { this.nativeBatches.delete(owner.sessionId); }
      }
      case "screenshot":
        return this.capture.screenshot(owner, callId, input, signal);
      case "preview":
        return this.capture.preview(owner, input, signal, this.previewHost);
      case "release":
        return this.release(owner);
    }
  }

  private observe(owner: DesktopOwner, callId: string, targetRef: string, query: string | undefined,
    signal: AbortSignal, reply?: DriverReply): Promise<CuaValue | CuaResult> {
    return this.observations.observe(owner, callId, targetRef, query, signal, reply)
      .then(value => this.foreground.annotate(owner, value));
  }

  private async release(owner: DesktopOwner): Promise<CuaValue | CuaResult> {
    this.previewHost?.finish(owner.sessionId);
    const confirmed = await this.options.driver.endOwnedSession(
      cuaSessionLabels(owner.sessionId, owner.runId),
    );
    this.forgetObservations(owner.sessionId, owner.epoch);
    if (!confirmed.confirmed) {
      await this.options.driver.stopOwnedService();
      this.options.control.disconnect(owner.sessionId, "电脑控制释放未确认，需重新配置后重试。");
      return failure("OUTCOME_UNKNOWN", "unknown");
    }
    this.options.control.releaseConfirmed(owner.sessionId, owner.runId, owner.epoch);
    return { kind: "released" };
  }

  private toFailure(error: unknown, input: CuaComputerParams): CuaResult {
    const mutating =
      input.action === "act" || input.action === "act_sequence" || input.action === "open_app" || input.action === "release";
    if (error instanceof CuaDriverFault)
      return failure(
        error.code,
        error.outcome === "unknown" || (mutating && error.code === "TIMEOUT")
          ? "unknown"
          : "not_executed",
        error.message,
      );
    return failure("DRIVER_ERROR", mutating ? "unknown" : "not_executed");
  }
}
