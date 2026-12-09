import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { BrowserWindow } from "electron";
import {
  computerUseUiCommandSchema,
  emptyComputerUseSnapshot,
  ComputerUseError,
  type ComputerUseUiCommand,
  type ComputerUseUiResult,
  type ComputerUseSnapshot,
  emptyDesktopPermissionPreparation,
  desktopSystemPermissionsSchema,
  computerDesktopCapabilitySchema,
  type DesktopSystemPermissions,
  type DesktopPermissionPreparation,
  type DesktopPermissionWait,
} from "../../shared/computer-use";
import type { UiRequest, AgentState } from "../../shared/agent";
import type { PermissionTier } from "../../shared/permissions";
import type { CuaPreviewState } from "../../shared/cua-computer";
import type { CuaApprovalDecision } from "./cua-desktop-service";
import { isCuaCommand, type ComputerUseCuaCommand } from "../../shared/cua-ui";
import {
  BrowserRelayProcess,
  type RelayConnection,
} from "../omp/browser-relay-process";
import type { ResolvedOmpRuntimeResources } from "../omp/runtime-resolver";
import type { BrowserContextCommand } from "../../../scripts/omp-browser-transport.mjs";
import {
  assertBrowserIdentity,
  browserRunIdentitySchema,
  type BrowserRunIdentity,
} from "./identity";
import { GrantStore, grantsPath } from "./grants";
import { BrowserProfiles } from "./browser-profiles";
import { isWorkspaceHtmlInput, resolveBrowseTarget, type ParsedBrowseUrl } from "./policy";
import { BrowserPageHost } from "./page-host";
import { loadManualPage } from "./manual-navigation";
import {
  BrowserViews,
  projectBrowserPage,
  type BrowserLayout,
  type BrowserViewEntry,
} from "./browser-views";
import { BrowserRelayPeer } from "./relay-peer";
import { BrowserApprovalBridge } from "./approval-bridge";
import { BrowserArtifactStore } from "./artifacts";
import type { HostDiagnosticsAdapter } from "../diagnostics/host-adapter";
import type { DiagnosticsScope } from "../../shared/diagnostics";
import { diagnosticsSessionReference, diagnosticsRunReference } from "../diagnostics/omp-adapter";
import { DesktopControl, desktopAccessPath } from "./desktop-host";
import { desktopPreviewStatusSchema, desktopTargetSchema, desktopCatalog, desktopCapabilityReady } from "./desktop-status";

type OwnedBrowserSession = {
  sourceCwd: string | null;
  executionCwd: string | null;
};
interface BrowserServiceOptions {
  root: string;
  runtime: ResolvedOmpRuntimeResources;
  hostDiagnostics?: Pick<HostDiagnosticsAdapter, "recordFailure">;
  getWindow: () => BrowserWindow | undefined;
  ownedSession: (sessionId: string, resolveExecutionCwd?: boolean) => Promise<OwnedBrowserSession>;
  isRunActive: (identity: BrowserRunIdentity) => boolean;
  permissionTier?: (sessionId: string) => Promise<PermissionTier>;
  /** Host platform for desktop admission and permission wording. */
  platform?: NodeJS.Platform;
  nativeContext: (command: BrowserContextCommand) => Promise<unknown>;
  publish: (snapshot: ComputerUseSnapshot) => void;
  publishApproval: (identity: BrowserRunIdentity, request: UiRequest) => void;
  removeApproval: (sessionId: string, id: string) => void;

  openExternal: (url: string) => Promise<void>;
  requestDesktopPermission?: (
    permission: "screenCapture" | "accessibility",
    signal?: AbortSignal,
  ) => Promise<"requestSent" | "alreadyGranted">;
  checkDesktopPermissions?: (signal?: AbortSignal) => Promise<DesktopSystemPermissions>;
  openDesktopPermissionSettings?: (
    permission: "screenCapture" | "accessibility",
  ) => Promise<void>;
  openPath: (path: string) => Promise<void>;
  computerRpc?: (
    sessionId: string,
    command: { type: string; [key: string]: unknown },
  ) => Promise<unknown>;
  stopComputer?: (sessionId: string) => Promise<void>;
  /** Cua installation and preview commands, owned by the desktop backend. */
  cuaUi?: (command: ComputerUseCuaCommand) => Promise<ComputerUseUiResult | null>;
  /**
   * Approval-time classification for the Cua `{action: ...}` contract.
   * An unavailable classification fails closed; native mode omits this hook.
   */
  cuaClassify?: (
    sessionId: string,
    runId: string,
    params: unknown,
    actorKey?: string,
  ) => CuaApprovalDecision | null;
  /**
   * Cua lifecycle hook. The native path keeps its own transport state, but a
   * Cua run also owns a Driver session, observations and a preview, so stop,
   * takeover and resume must reach that backend or it leaks them.
   */
  cuaLifecycle?: (event: {
    kind: "stop" | "takeover" | "resume";
    sessionId: string;
    runId?: string;
    epoch?: number;
  }) => void | Promise<void>;
}
export { clampBrowserBounds } from "./browser-views";

type Entry = BrowserViewEntry & {
  peer: BrowserRelayPeer;
  connection?: RelayConnection;
  controller: AbortController;
  restoreController: AbortController;
  operation: Promise<void>;
};
/** The fixed Renderer merges live/history cards without computerUse metadata. Prefer verified history for completed screenshots. */
export function presentBrowserAgent(
  state: AgentState,
  persisted: ReadonlySet<string>,
): AgentState {
  return {
    ...state,
    tools: state.tools.filter(
      (tool) =>
        !tool.computerUse?.artifactId ||
        !persisted.has(tool.id) ||
        tool.status === "running" ||
        tool.status === "pending",
    ),
  };
}
export class BrowserService {
  /**
   * The platform this service reasons about. It is the host platform by
   * default; an injected value exists so a Windows/Linux policy can be checked
   * where it really runs, not only on the machine that happens to build it.
   */
  private readonly platform: NodeJS.Platform;
  readonly approvals: BrowserApprovalBridge;
  readonly artifacts: BrowserArtifactStore;
  private grants: GrantStore;
  private browserProfiles: BrowserProfiles;
  private desktop: DesktopControl;
  private revision = 0;
  private relay: BrowserRelayProcess;
  private historyCalls = new Map<string, Set<string>>();
  private entries = new Map<string, Entry>();
  private layout: BrowserLayout = { sessionId: null, visible: false, overlay: false, bounds: null };
  private readonly views: BrowserViews;
  private permissions: DesktopPermissionPreparation = {
    ...emptyDesktopPermissionPreparation(), supported: false,
  };
  private permissionCheck: Promise<void> | null = null;
  private permissionLifetime = new AbortController();
  private permissionRequest: { id: string; controller: AbortController; promise: Promise<void> } | null = null;
  private permissionDialogVisible = false;
  private permissionInteractionDone: ReturnType<typeof Promise.withResolvers<void>> | null = null;
  private permissionInteractionTimer: ReturnType<typeof setTimeout> | null = null;
  private permissionWaits = new Map<string, {
    identity: DesktopPermissionWait;
    promise: Promise<boolean>;
    settle: (continued: boolean) => void;
  }>();
  // A run starts with no TCC confirmation on purpose: the native desktop
  // worker can only be created after a fresh check inside that run.
  private systemPermissionsConfirmed = new Set<string>();
  private layoutVersion = 0;
  private uiSession: string | null | undefined;
  private disposed = false;
  private stoppingComputerRuns = new Set<string>();
  private cuaFacts: ((sessionId: string | null) => { cuaPreview: CuaPreviewState | null }) | null = null;
  constructor(private options: BrowserServiceOptions) {
    this.platform = options.platform ?? process.platform;
    this.views = new BrowserViews(
      () => this.options.getWindow(),
      () => this.disposed,
      () => this.syncViews(),
      (id) => { void this.takeover(id); },
    );
    // macOS is the only platform with the system permission entries this
    // product guides the user through; elsewhere they are reported unsupported
    // instead of being probed and shown as missing.
    this.permissions = { ...this.permissions, supported: this.platform === "darwin" };
    this.grants = new GrantStore(grantsPath(options.root));
    this.browserProfiles = new BrowserProfiles(this.grants);
    // Only the Cua backend was designed for three desktops. A host without it
    // keeps the legacy admission set, so a Linux build never claims an
    // unverified native capability.
    this.desktop = new DesktopControl(
      desktopAccessPath(options.root),
      this.platform,
      options.cuaClassify ? "cua" : "native",
    );
    this.relay = new BrowserRelayProcess(options.runtime, {
      onUnexpectedExit: (id) => this.connectionFailed(id),
    });
    this.artifacts = new BrowserArtifactStore(
      join(options.root, "computer-use-artifacts"),
    );
    this.approvals = new BrowserApprovalBridge({
      grants: this.grants,
      current: (id) => this.current(id),
      permissionTier: options.permissionTier,
      publish: options.publishApproval,
      remove: options.removeApproval,
    });
  }
  private connectionFailed(connectionId: string) {
    const entry = [...this.entries.values()].find(
      (item) => item.connection?.identity.connectionId === connectionId,
    );
    if (!entry?.identity || entry.phase !== "active") return;
    entry.error = "浏览器连接已断开，当前自动操作已取消。";
    void this.endRun(
      entry.identity.sessionId,
      entry.identity.runId,
      entry.identity.generation,
    ).catch(() => {});
  }
  selectUiSession(sessionId: string | null) {
    if (this.uiSession === sessionId) return;
    this.layoutVersion++;
    this.uiSession = sessionId;
    this.layout = { sessionId, visible: false, overlay: false, bounds: null };
    this.syncViews();
    this.publish(sessionId);
  }
  confirmHistory(sessionId: string, callId: string): boolean {
    const calls = this.historyCalls.get(sessionId) ?? new Set<string>();
    if (calls.has(callId)) return false;
    calls.add(callId);
    this.historyCalls.set(sessionId, calls);
    return true;
  }
  /** The single desktop owner stays in this service; the Cua backend reuses it. */
  control(): DesktopControl {
    return this.desktop;
  }
  /** The preview is the one Cua fact published with the snapshot. */
  setCuaFacts(provider: (sessionId: string | null) => { cuaPreview: CuaPreviewState | null }): void {
    this.cuaFacts = provider;
  }
  /**
   * Best effort, but awaitable: the Driver session revoke must be confirmed
   * inside the original stop/takeover flow before this run's owner is cleared.
   * A cleanup failure itself never turns into a user-visible stop failure.
   */
  private notifyCua(event: {
    kind: "stop" | "takeover" | "resume";
    sessionId: string;
    runId?: string;
    epoch?: number;
  }): Promise<void> {
    try {
      return Promise.resolve(this.options.cuaLifecycle?.(event)).catch(() => undefined);
    } catch {
      return Promise.resolve();
    }
  }

  republish(sessionId: string | null): void {
    this.publish(sessionId);
  }
  presentAgent(state: AgentState): AgentState {
    return presentBrowserAgent(
      state,
      this.historyCalls.get(state.sessionId ?? "") ?? new Set(),
    );
  }
  current(sessionId: string): BrowserRunIdentity | null {
    const entry = this.entries.get(sessionId);
    return !this.disposed &&
      entry?.phase === "active" &&
      entry.identity &&
      this.options.isRunActive(entry.identity)
      ? entry.identity
      : null;
  }
  private manualIdentity(
    sessionId: string,
    info: OwnedBrowserSession,
    runId: string = randomUUID(),
    generation = 0,
  ): BrowserRunIdentity {
    return {
      sessionId,
      runId,
      generation,
      connectionId: randomUUID(),
      role: "root",
      mode: "agent",
      ...info,
    };
  }
  private async entry(sessionId: string, owner?: OwnedBrowserSession): Promise<Entry> {
    if (this.disposed) throw new Error("Browser service is disposed");
    const info = owner ?? await this.options.ownedSession(sessionId);
    if (this.disposed) throw new Error("Browser service is disposed");
    let entry = this.entries.get(sessionId);
    if (entry) return entry;
    const manual = this.manualIdentity(sessionId, info);
    const host = new BrowserPageHost({
      current: () =>
        this.current(sessionId) ?? this.entries.get(sessionId)?.manual ?? null,
      manual: () => this.disposed ? null : this.entries.get(sessionId)?.manual ?? null,
      access: (identity, target) => this.access(identity, target),
      profileId: (id) => this.browserProfiles.profileId(id),
      onChange: () => {
        const entry = this.entries.get(sessionId);
        if (
          entry &&
          (!entry.activeTargetId ||
            !host.findTarget(sessionId, entry.activeTargetId))
        )
          entry.activeTargetId = host.targets(sessionId)[0]?.targetId ?? null;
        this.syncViews();
        this.publish(sessionId);
      },
    });
    entry = {
      identity: null,
      manual,
      phase: "idle",
      host,
      peer: new BrowserRelayPeer(
        host,
        (tabId) => {
          entry!.activeTargetId = host.targetForTab(
            this.current(sessionId)!,
            tabId,
          );
          this.syncViews();
          this.publish(sessionId);
        },
        (id) => this.connectionFailed(id),
      ),
      controller: new AbortController(),
      restoreController: new AbortController(),
      operation: Promise.resolve(),
      activeTargetId: null,
      waitingLease: false,
      error: null,
    };
    this.entries.set(sessionId, entry);
    return entry;
  }
  private async access(identity: BrowserRunIdentity, target: ParsedBrowseUrl) {
    const active = this.current(identity.sessionId),
      entry = this.entries.get(identity.sessionId);
    if (!entry) throw new ComputerUseError("CANCELLED", "浏览器会话已结束。");
    assertBrowserIdentity(identity, active ?? entry.manual);
    if (target.protocol === "file:") return; // resolveBrowseTarget has already checked the authorized real workspace.
    if (active)
      await this.approvals.requestAccess(
        identity,
        target,
        "浏览器需要访问这个网站。",
        entry.controller.signal,
      );
    else if (!this.grants.hasGrant(identity.sessionId, target, identity.runId))
      throw new ComputerUseError("ORIGIN_DENIED", "该网站尚未获授权。");
    assertBrowserIdentity(
      identity,
      this.current(identity.sessionId) ?? entry.manual,
    );
  }
  async beginRun(
    identity: BrowserRunIdentity,
    signal?: AbortSignal,
  ): Promise<void> {
    browserRunIdentitySchema.parse(identity);
    const info = await this.options.ownedSession(identity.sessionId);
    const entry = await this.entry(identity.sessionId, info);
    await entry.operation;
    if (entry.identity) throw new Error("End the previous browser run first");
    if (
      info.sourceCwd !== identity.sourceCwd ||
      info.executionCwd !== identity.executionCwd
    )
      throw new ComputerUseError(
        "ORIGIN_DENIED",
        "浏览器工作目录与所属会话不一致。",
      );
    if (signal?.aborted)
      throw new ComputerUseError("CANCELLED", "浏览器启动已取消。");
    entry.identity = { ...identity };
    entry.manual = this.manualIdentity(
      identity.sessionId,
      info,
      identity.runId,
      identity.generation,
    );
    this.desktop.begin(identity.sessionId, identity.runId, identity.generation);
    // Force Main to re-check TCC before this run may initialize the native
    // desktop worker. The flag becomes true only after that check passes.
    this.systemPermissionsConfirmed.delete(identity.sessionId);
    try {
      await this.syncComputer(identity.sessionId);
    } catch (error) {
      this.desktop.end(identity.sessionId, identity.runId);
      this.stoppingComputerRuns.delete(`${identity.sessionId}:${identity.runId}`);
      entry.identity = null;
      throw error;
    }
    entry.phase = "active";
    entry.controller = new AbortController();
    entry.error = null;
    const cancel = () => {
      void this.endRun(identity.sessionId, identity.runId, identity.generation);
    };
    signal?.addEventListener("abort", cancel, { once: true });
    this.artifacts.beginRun(identity.sessionId, identity.runId);
    const operation = (async () => {
      try {
        const connection = await this.relay.start(
          identity,
          entry.controller.signal,
        );
        entry.connection = connection;
        assertBrowserIdentity(identity, this.current(identity.sessionId));
        await entry.peer.connect(connection);
        assertBrowserIdentity(identity, this.current(identity.sessionId));
        await this.options.nativeContext({
          action: "begin",
          identity,
          endpoint: connection.endpoint,
          agentToken: connection.agentToken,
        });
        assertBrowserIdentity(identity, this.current(identity.sessionId));
      } catch (error) {
        if (entry.phase === "active") entry.phase = "idle";
        entry.controller.abort();
        this.approvals.cancel(identity.sessionId);
        await this.disconnect(entry);
        await this.options
          .nativeContext({ action: "end", identity })
          .catch(() => {});
        this.desktop.end(identity.sessionId, identity.runId);
        this.stoppingComputerRuns.delete(`${identity.sessionId}:${identity.runId}`);
        void this.syncComputer(identity.sessionId).catch(() => {});
        entry.identity = null;
        this.artifacts.endRun(identity.sessionId, identity.runId);
        throw error;
      } finally {
        signal?.removeEventListener("abort", cancel);
      }
    })();
    entry.operation = operation.catch(() => {});
    await operation;
  }
  private async disconnect(entry: Entry) {
    entry.host.detachAll(entry.manual.sessionId);
    if (entry.connection) {
      const id = entry.connection.identity.connectionId;
      await entry.peer.disconnect(id);
      await this.relay.stop(id);
      entry.connection = undefined;
    }
  }
  async endRun(
    sessionId: string,
    runId: string,
    generation: number,
    restorePages = true,
  ): Promise<void> {
    const entry = this.entries.get(sessionId),
      identity = entry?.identity;
    if (
      !entry ||
      !identity ||
      identity.runId !== runId ||
      identity.generation !== generation
    )
      return;
    if (entry.phase === "idle") return entry.operation;
    const operationId = this.options.hostDiagnostics ? randomUUID() : undefined;
    const scope = operationId ? {
      sessionId: diagnosticsSessionReference(sessionId), runId: diagnosticsRunReference(runId), generation,
    } : undefined;
    // The exact owner epoch must be captured before any cleanup can drop the
    // owner: the Cua backend uses it to confirm the revoke of this segment,
    // and a stale cleanup must not unlock a newer ownership.
    const owner = this.desktop.owner(sessionId, runId);
    this.desktop.stop(sessionId);
    const cuaStopped = this.notifyCua({
      kind: "stop",
      sessionId,
      runId,
      epoch: owner?.epoch ?? 0,
    });
    const computerStopped = this.syncComputer(sessionId).catch(() => {});
    entry.phase = "idle";
    entry.manual = {
      ...entry.manual,
      connectionId: randomUUID(),
    };
    entry.controller.abort();
    this.approvals.cancel(sessionId);
    entry.restoreController.abort();
    entry.restoreController = new AbortController();
    const rebuilt = entry.host.revokeAutomation(
      sessionId,
      restorePages,
      entry.restoreController.signal,
    );
    void rebuilt.catch(() => {});
    entry.host.detachAll(sessionId);
    this.syncViews();
    const previous = entry.operation;
    const operation = previous.then(async () => {
      // The Driver revoke and its confirmed release finish before end() clears
      // the run. Otherwise an unconfirmed stop would unlock the desktop.
      await cuaStopped;
      await computerStopped;
      await this.disconnect(entry);
      await this.options
        .nativeContext({ action: "end", identity: entry.identity ?? identity })
        .catch(() => {
          this.recordCleanupFailure(operationId, scope);
          entry.error ??= "浏览器连接已撤销。";
        });
      await rebuilt.catch(() => {
        this.recordCleanupFailure(operationId, scope);
        entry.error = "原生操作已取消，但页面安全重建失败，请重新打开。";
      });
      entry.identity = null;
      entry.manual = { ...entry.manual, runId: randomUUID() };
      this.artifacts.endRun(sessionId, runId);
      this.desktop.end(sessionId, runId);
      this.stoppingComputerRuns.delete(`${sessionId}:${runId}`);
      try {
        this.grants.clearRunGrants(sessionId, runId);
      } catch {
        this.recordCleanupFailure(operationId, scope);
        entry.error = "浏览器控制已撤销，但本次授权记录清理失败。";
      }
      this.syncViews();
      this.publish(sessionId);
    });
    entry.operation = operation.catch(() => {});
    await operation;
  }
  private async takeover(sessionId: string) {
    const entry = await this.entry(sessionId);
    if (entry.phase === "paused") {
      await entry.operation;
      return;
    }
    const identity = entry.identity;
    entry.phase = "paused";
    entry.manual = { ...entry.manual, connectionId: randomUUID() };
    entry.controller.abort();
    this.approvals.cancel(sessionId);
    entry.restoreController.abort();
    entry.restoreController = new AbortController();
    const rebuilt = entry.host.revokeAutomation(
      sessionId,
      true,
      entry.restoreController.signal,
    );
    void rebuilt.catch(() => {});
    entry.host.detachAll(sessionId);
    this.syncViews();
    const previous = entry.operation;
    const operation = previous.then(async () => {
      try {
        if (identity && entry.identity)
          await this.options.nativeContext({
            action: "suspend",
            identity: entry.identity,
          });
      } catch (error) {
        entry.error = "浏览器控制已撤销，但原生暂停失败，请停止并重新连接。";
        throw error;
      } finally {
        await this.disconnect(entry);
        await rebuilt.catch(() => {
          entry.error = "原生操作已取消，但页面安全重建失败，请重新打开。";
        });
        this.publish(sessionId);
      }
    });
    entry.operation = operation.catch(() => {});
    await operation;
  }
  private async resume(sessionId: string) {
    const entry = await this.entry(sessionId);
    await entry.operation;
    const previous = entry.identity;
    if (entry.phase === "paused" && !previous) {
      entry.phase = "idle";
      entry.error = null;
      this.syncViews();
      this.publish(sessionId);
      return;
    }
    if (
      entry.phase !== "paused" ||
      !previous ||
      !this.options.isRunActive(previous)
    )
      throw new ComputerUseError(
        "CANCELLED",
        "当前没有可恢复的 Agent 浏览器运行。",
      );
    const identity = { ...previous, connectionId: randomUUID() };
    entry.identity = identity;
    entry.phase = "active";
    entry.controller = new AbortController();
    const operation = (async () => {
      try {
        const connection = await this.relay.start(
          identity,
          entry.controller.signal,
        );
        entry.connection = connection;
        assertBrowserIdentity(identity, this.current(sessionId));
        await entry.peer.connect(connection);
        assertBrowserIdentity(identity, this.current(sessionId));
        await this.options.nativeContext({
          action: "resume",
          identity,
          endpoint: connection.endpoint,
          agentToken: connection.agentToken,
        });
        assertBrowserIdentity(identity, this.current(sessionId));
        this.publish(sessionId);
      } catch (error) {
        if (
          entry.phase === "active" &&
          entry.identity?.connectionId === identity.connectionId
        )
          entry.phase = "paused";
        entry.controller.abort();
        await this.disconnect(entry);
        throw error;
      }
    })();
    entry.operation = operation.catch(() => {});
    await operation;
  }
  private snapshot(sessionId: string | null): ComputerUseSnapshot {
    const empty = {
      ...emptyComputerUseSnapshot(sessionId),
      revision: ++this.revision,
      desktop: this.desktop.projection(sessionId),
      permissions: this.permissions,
      ...(this.cuaFacts ? this.cuaFacts(sessionId) : {}),
    };
    if (!sessionId) return empty;
    const entry = this.entries.get(sessionId);
    if (!entry) return empty;
    return {
      ...empty,
      ...projectBrowserPage(sessionId, entry, this.grants,
        this.layout.sessionId === sessionId && this.layout.visible &&
        !this.layout.overlay && !this.permissionDialogVisible),
    };
  }
  private publish(sessionId: string | null) {
    if (this.uiSession !== undefined && this.uiSession !== sessionId) return;
    this.options.publish(this.snapshot(sessionId));
  }
  private syncViews() {
    this.views.sync(this.layout, this.entries, this.permissionDialogVisible);
  }
  private publishPermissions(): void {
    this.permissions = { ...this.permissions, revision: this.permissions.revision + 1,
      waits: [...this.permissionWaits.values()].map(wait => wait.identity) };
    if (!this.disposed) this.options.publish(this.snapshot(this.uiSession ?? this.layout.sessionId));
  }
  /** Host fact sent to OMP before it is allowed to probe the native worker. */
  private systemPermissionsReady(sessionId: string): boolean {
    if (this.platform !== "darwin") return true;
    return this.systemPermissionsConfirmed.has(sessionId) &&
      this.permissions.screenCapture === "granted" &&
      this.permissions.accessibility === "granted";
  }
  private confirmSystemPermissions(sessionId: string): boolean {
    const ready = this.platform !== "darwin" ||
      (this.permissions.screenCapture === "granted" && this.permissions.accessibility === "granted");
    if (ready) this.systemPermissionsConfirmed.add(sessionId);
    else this.systemPermissionsConfirmed.delete(sessionId);
    return ready;
  }
  private recordPermissionFailure(operationId: string, outcome: "failed" | "cancelled" = "failed"): void {
    try {
      this.options.hostDiagnostics?.recordFailure({ hostOperationId: operationId }, {
        operationId, boundary: "computer_control", outcome,
        reasonCode: outcome === "cancelled" ? "aborted" : "unknown",
      });
    } catch { /* Diagnostic failures do not change permission state. */ }
  }
  private checkPermissions(): Promise<void> {
    if (this.permissionCheck) return this.permissionCheck;
    this.systemPermissionsConfirmed.clear();
    const operationId = randomUUID();
    this.permissions = { ...this.permissions, phase: "checking", error: null };
    this.publishPermissions();
    const checking = (async () => {
      try {
        if (this.platform !== "darwin") {
          this.permissions = { ...this.permissions, screenCapture: "unsupported", accessibility: "unsupported" };
        } else {
          if (!this.options.checkDesktopPermissions) throw new Error("Permission checking unavailable");
          const result = desktopSystemPermissionsSchema.parse(await this.options.checkDesktopPermissions(this.permissionLifetime.signal));
          if (this.disposed) return;
          this.permissions = { ...this.permissions, ...result };
        }
        this.permissions = { ...this.permissions, checkedAt: new Date().toISOString(),
          phase: this.permissionRequest ? "requesting" : "idle", error: null };
      } catch {
        if (this.disposed) return;
        this.permissions = { ...this.permissions, screenCapture: "unknown", accessibility: "unknown",
          phase: "error", error: "暂时无法检查系统权限，请重试。" };
        this.recordPermissionFailure(operationId);
      } finally { this.publishPermissions(); }
    })();
    this.permissionCheck = checking;
    void checking.finally(() => { if (this.permissionCheck === checking) this.permissionCheck = null; });
    return checking;
  }
  private async beginPermissionInteraction(): Promise<void> {
    if (this.permissionInteractionDone) throw new ComputerUseError("INVALID_REQUEST", "请先完成或关闭当前系统权限设置。");
    this.permissionInteractionDone = Promise.withResolvers<void>();
    this.desktop.setPermissionInteraction(true);
    this.permissions = { ...this.permissions, interaction: true };
    this.publishPermissions();
    // Revocation is acknowledged by every live transport before the system UI
    // opens. A worker whose desktop operation is pending cannot ack yet: its
    // classification waits for this very interaction to finish, so the ack
    // would time out and the old failure path killed the worker mid-task.
    // The ack is retried by finishPermissionInteraction once the worker can
    // respond; until then the operation only waits, it does not execute input.
    try { await this.syncActiveComputers({ tolerateInteractionFailure: true }); }
    catch { /* The retry at interaction finish covers the safety check. */ }
    this.permissionInteractionTimer = setTimeout(() => {
      for (const wait of [...this.permissionWaits.values()]) wait.settle(false);
      void this.finishPermissionInteraction().catch(() => {});
    }, 300_000);
    this.permissionInteractionTimer.unref();
  }
  private async finishPermissionInteraction(): Promise<void> {
    if (this.permissionInteractionTimer) clearTimeout(this.permissionInteractionTimer);
    this.permissionInteractionTimer = null;
    if (this.permissionRequest) this.recordPermissionFailure(this.permissionRequest.id, "cancelled");
    this.permissionRequest?.controller.abort();
    this.permissionRequest = null;
    this.permissions = { ...this.permissions, interaction: false, activePermission: null,
      phase: this.permissions.phase === "error" ? "error" : "idle" };
    this.desktop.setPermissionInteraction(false);
    const done = this.permissionInteractionDone;
    this.permissionInteractionDone = null;
    // Resolve the pending classification wait before the resync: the worker
    // can only answer the sync after its pending computer operation receives
    // the approval reply that this resolution unblocks.
    done?.resolve();
    // Returning from system settings does not change product authorization.
    try { await this.syncActiveComputers({ tolerateInteractionFailure: true }); }
    finally { this.publishPermissions(); }
  }
  private startPermissionRequest(permission: "screenCapture" | "accessibility"): ComputerUseUiResult {
    if (this.platform !== "darwin" || !this.options.requestDesktopPermission)
      throw new ComputerUseError("INVALID_REQUEST", "系统权限请求目前不可用。");
    if (this.permissionRequest)
      return { kind: "permissionRequest", status: "accepted", operationId: this.permissionRequest.id };
    if (this.permissions.interaction)
      throw new ComputerUseError("INVALID_REQUEST", "请先返回并检查当前系统权限，或关闭设置后重试。");
    const id = randomUUID(), controller = new AbortController();
    const request = { id, controller, promise: Promise.resolve() };
    this.permissionRequest = request;
    this.permissions = { ...this.permissions, phase: "requesting", activePermission: permission, error: null };
    // Run after the short acceptance response; never hold IPC until the user answers macOS.
    request.promise = Promise.resolve().then(async () => {
      try {
        await this.beginPermissionInteraction();
        if (controller.signal.aborted) return;
        await this.options.requestDesktopPermission!(permission, controller.signal);
        if (controller.signal.aborted || this.disposed) return;
        await this.checkPermissions();
        if (controller.signal.aborted || this.permissionRequest !== request || this.disposed) return;
        if (this.permissions[permission] === "granted") {
          this.permissionRequest = null;
          await this.finishPermissionInteraction();
        } else this.permissions = { ...this.permissions, phase: "waiting", activePermission: null };
      } catch {
        if (controller.signal.aborted || this.disposed) return;
        this.permissions = { ...this.permissions, phase: "error", activePermission: null,
          error: "系统请求未完成。请重新检查，或前往系统设置。" };
        this.recordPermissionFailure(id);
      } finally {
        if (this.permissionRequest === request) this.permissionRequest = null;
        this.publishPermissions();
      }
    });
    this.publishPermissions();
    return { kind: "permissionRequest", status: "accepted", operationId: id };
  }
  private waitForPermissions(sessionId: string): Promise<boolean> {
    const context = this.desktop.context(sessionId);
    if (!context.runId) return Promise.resolve(false);
    const existing = this.permissionWaits.get(sessionId);
    if (existing && existing.identity.runId === context.runId && existing.identity.generation === context.generation)
      return existing.promise;
    existing?.settle(false);
    const entry = this.entries.get(sessionId);
    if (!entry || entry.controller.signal.aborted) return Promise.resolve(false);
    const deferred = Promise.withResolvers<boolean>();
    const identity = { id: randomUUID(), sessionId, runId: context.runId, generation: context.generation };
    const timer = setTimeout(() => settle(false), 300_000);
    timer.unref();
    const abort = () => settle(false);
    const settle = (continued: boolean) => {
      if (this.permissionWaits.get(sessionId)?.identity.id !== identity.id) return;
      clearTimeout(timer);
      entry.controller.signal.removeEventListener("abort", abort);
      this.permissionWaits.delete(sessionId);
      if (!continued && this.desktop.context(sessionId).phase === "waiting_permission")
        this.desktop.takeover(sessionId);
      deferred.resolve(continued);
      this.publishPermissions();
    };
    this.permissionWaits.set(sessionId, { identity, promise: deferred.promise, settle });
    entry.controller.signal.addEventListener("abort", abort, { once: true });
    this.desktop.waitForPermissions(sessionId);
    this.publishPermissions();
    return deferred.promise;
  }
  private async ensureComputerPermissions(sessionId: string): Promise<boolean> {
    // Browser-only fixtures have no desktop permission probe.
    if (!this.options.checkDesktopPermissions) return true;
    if (this.systemPermissionsReady(sessionId) &&
        desktopCapabilityReady(this.desktop.projection(sessionId).capabilities)) return true;
    // Check TCC before the first native desktop probe. The OMP worker keeps one
    // native DesktopSession for the lifetime of its RPC process; probing while
    // permission is denied can initialize that session against the old state.
    // The OMP transport also refuses to probe until Main publishes this fact.
    await this.checkPermissions();
    if (!this.confirmSystemPermissions(sessionId)) {
      const waiting = this.waitForPermissions(sessionId);
      await this.syncComputer(sessionId);
      return waiting;
    }
    const context = this.desktop.context(sessionId);
    let probe: unknown;
    try { probe = await this.computerCall(sessionId, { type: "bosagent_computer_probe" }); }
    catch { this.desktop.noteCapabilities(sessionId, null); }
    const value = computerDesktopCapabilitySchema.safeParse(
      probe && typeof probe === "object" && "capabilities" in probe ? probe.capabilities : null,
    );
    const current = this.desktop.context(sessionId);
    if (current.runId !== context.runId || current.generation !== context.generation) return false;
    if (value.success) this.desktop.noteCapabilities(sessionId, value.data);
    // A failed backend is not evidence of denied system permission.
    if (!value.success) {
      this.systemPermissionsConfirmed.delete(sessionId);
      throw new ComputerUseError("INVALID_REQUEST", "无法检查电脑执行端，请重试。");
    }
    if (desktopCapabilityReady(value.data)) return true;
    this.systemPermissionsConfirmed.delete(sessionId);
    if (value.data.capturePermission === "granted" && value.data.axPermission === "granted" && value.data.inputPermission === "granted")
      throw new ComputerUseError("INVALID_REQUEST", "系统权限已授予，但电脑执行端尚未就绪。请检查执行端错误后重试。");
    if (this.platform === "win32")
      throw new ComputerUseError("INVALID_REQUEST", "Windows 电脑执行端尚未就绪。请保持桌面解锁、目标窗口可见后重试。");
    const waiting = this.waitForPermissions(sessionId);
    await this.syncComputer(sessionId);
    return waiting;
  }
  async classifyComputer(sessionId: string, params: unknown, actorKey?: string) {
    const identity = this.current(sessionId);
    if (!identity) throw new ComputerUseError("CANCELLED", "电脑控制请求已取消。");
    if (this.options.cuaClassify)
      return this.options.cuaClassify(sessionId, identity.runId, params, actorKey) ??
        { kind: "reject" as const, appKey: null, appName: null, message: "电脑执行端尚未就绪。" };
    if (["user_control", "stopping", "disconnected"].includes(this.desktop.context(sessionId).phase))
      throw new ComputerUseError("CANCELLED", "电脑控制已暂停，请重新发起操作。");
    if (this.permissionInteractionDone) {
      const signal = this.entries.get(sessionId)!.controller.signal;
      const done = this.permissionInteractionDone.promise;
      await new Promise<void>((resolve, reject) => {
        const abort = () => { signal.removeEventListener("abort", abort); reject(new ComputerUseError("CANCELLED", "电脑控制请求已取消。")); };
        if (signal.aborted) { abort(); return; }
        signal.addEventListener("abort", abort, { once: true });
        void done.then(() => { signal.removeEventListener("abort", abort); resolve(); });
      });
    }
    if (this.desktop.authorizationState() === "unasked")
      return this.desktop.classify(sessionId, params, []);
    if (!await this.ensureComputerPermissions(sessionId))
      return { kind: "reject" as const, appKey: null, appName: null, message: "电脑控制权限设置已取消，请重新发起操作。" };
    assertBrowserIdentity(identity, this.current(sessionId));
    const catalog = await this.computerCatalog(sessionId);
    const decision = this.desktop.classify(sessionId, params, catalog);
    if (decision.kind === "reject") return decision;
    const entry = this.entries.get(sessionId);
    if (!entry?.identity || !this.current(sessionId))
      throw new ComputerUseError("CANCELLED", "电脑控制请求已取消。");
    const waiting = this.desktop.acquire(sessionId, entry.controller.signal);
    this.publish(sessionId);
    await waiting;
    await this.syncComputer(sessionId);
    this.publish(sessionId);
    return this.desktop.classify(sessionId, params, catalog);
  }
  private async computerCatalog(sessionId: string) {
    const status = await this.computerCall(sessionId, { type: "bosagent_computer_status" });
    return desktopCatalog(status);
  }
  private async refreshDesktop(sessionId: string): Promise<void> {
    // Never create the native worker before TCC is confirmed for this run.
    if (this.options.checkDesktopPermissions) {
      await this.checkPermissions();
      if (!this.confirmSystemPermissions(sessionId)) {
        await this.syncComputer(sessionId);
        throw new ComputerUseError("UNAUTHORIZED", "系统权限尚未授予，请完成屏幕录制和辅助功能授权后重试。");
      }
    }
    const probe = await this.computerCall(sessionId, { type: "bosagent_computer_probe" });
    if (probe && typeof probe === "object" && "capabilities" in probe && probe.capabilities && typeof probe.capabilities === "object")
      this.desktop.noteCapabilities(sessionId, computerDesktopCapabilitySchema.parse(probe.capabilities));
    await this.syncComputer(sessionId);
  }
  private async syncComputer(
    sessionId: string,
    options: { tolerateInteractionFailure?: boolean } = {},
  ): Promise<void> {
    if (!this.options.computerRpc) return; // Browser-only hosts have no desktop transport.
    const context = {
      ...this.desktop.context(sessionId),
      systemPermissionsReady: this.systemPermissionsReady(sessionId),
    };
    let reported: unknown;
    try {
      reported = await this.computerCall(sessionId, {
        type: "bosagent_computer_context", context,
      });
      if (!reported || typeof reported !== "object" ||
          !("enabled" in reported) || reported.enabled !== context.enabled ||
          !("phase" in reported) || reported.phase !== context.phase ||
          !("abortedInputs" in reported) || !Number.isInteger(reported.abortedInputs))
        throw new Error("Computer context acknowledgement is invalid");
    } catch {
      const current = this.desktop.context(sessionId);
      if (current.runId !== context.runId || current.generation !== context.generation || !context.runId)
        throw new ComputerUseError("CANCELLED", "电脑控制请求已过期。");
      // During a permission interaction a failure is expected: a worker with
      // a pending desktop operation cannot answer until the interaction that
      // blocks its classification finishes. Killing the session here would
      // abort the task the user is trying to continue; the interaction-finish
      // resync performs the safety check once the worker can respond.
      if (options.tolerateInteractionFailure && this.permissions.interaction) return;
      const message = "电脑控制状态同步失败，已请求停止对应会话。请检查任务状态后重试。";
      const entry = this.entries.get(sessionId);
      if (entry) entry.error = message;
      this.desktop.disconnect(sessionId, message);
      try { this.publish(sessionId); } catch { /* Renderer delivery cannot prevent stopping native input. */ }
      const identity = this.entries.get(sessionId)?.identity;
      if (this.options.hostDiagnostics) {
        const operationId = randomUUID();
        try {
          this.options.hostDiagnostics.recordFailure({
            sessionId: diagnosticsSessionReference(sessionId),
            ...(identity ? { runId: diagnosticsRunReference(identity.runId), generation: identity.generation } : {}),
            hostOperationId: operationId,
          }, { operationId, boundary: "computer_control", outcome: "outcome_unknown", reasonCode: "unknown" });
        } catch { /* Control failures retain their original result if diagnostics fail. */ }
      }
      const stoppingKey = `${sessionId}:${context.runId}`;
      if (!this.stoppingComputerRuns.has(stoppingKey)) {
        this.stoppingComputerRuns.add(stoppingKey);
        await this.options.stopComputer?.(sessionId).catch(() => {});
      }
      throw new ComputerUseError("OUTCOME_UNKNOWN", message);
    }
    const abortedInputs =
      reported &&
      typeof reported === "object" &&
      "abortedInputs" in reported &&
      typeof reported.abortedInputs === "number"
        ? reported.abortedInputs
        : 0;
    if (!context.inputAllowed && abortedInputs > 0)
      this.desktop.noteUnconfirmed(sessionId);
    if (this.permissions.interaction && abortedInputs > 0)
      throw new ComputerUseError("OUTCOME_UNKNOWN", "有电脑输入尚待确认，请先接管或停止相关任务再设置权限。");
    const status = await this.computerCall(sessionId, { type: "bosagent_computer_status" });
    this.applyComputerStatus(sessionId, context.runId, context.generation, status);
  }
  private applyComputerStatus(sessionId: string, runId: string | null, generation: number, status: unknown): void {
    const context = this.desktop.context(sessionId);
    if (!runId || context.runId !== runId || context.generation !== generation) return;
    if (!status || typeof status !== "object") return;
    if ("capabilities" in status)
      this.desktop.noteCapabilities(sessionId, status.capabilities === null ? null : computerDesktopCapabilitySchema.parse(status.capabilities));
    if ("preview" in status) {
      if (status.preview === null) this.desktop.notePreview(sessionId, runId, null, null, null);
      const parsed = desktopPreviewStatusSchema.safeParse(status.preview);
      if (parsed.success && parsed.data.runId === runId && parsed.data.generation === generation) {
        const preview = parsed.data;
        this.desktop.notePreview(sessionId, runId, preview.token, preview.capturedAt, preview.windowId);
      }
    }
    const target = desktopTargetSchema.safeParse("target" in status ? status.target : null);
    if (target.success && context.authorized)
      this.desktop.noteTarget(sessionId, target.data.appKey, target.data.app, target.data.title);
  }
  async refreshComputerAfterTool(sessionId: string, runId: string): Promise<void> {
    if (this.options.cuaClassify) return;
    const context = this.desktop.context(sessionId);
    if (!this.options.computerRpc || context.runId !== runId) return;
    try {
      const status = await this.computerCall(sessionId, { type: "bosagent_computer_status" });
      this.applyComputerStatus(sessionId, runId, context.generation, status);
      const current = this.desktop.context(sessionId);
      if (current.runId !== runId || current.generation !== context.generation) return;
      if (status && typeof status === "object" && "activeOperations" in status &&
          status.activeOperations === 0)
        await this.desktop.release(sessionId, runId, () => this.syncComputer(sessionId));
      this.desktop.noteError(sessionId, null);
      this.publish(sessionId);
    } catch (error) {
      const current = this.desktop.context(sessionId);
      if (current.runId === runId && current.generation === context.generation) {
        this.desktop.noteError(sessionId, "桌面预览刷新失败，当前显示上次采样。");
        this.publish(sessionId);
      }
      throw error;
    }
  }
  private async syncActiveComputers(
    options: { tolerateInteractionFailure?: boolean } = {},
  ): Promise<void> {
    await Promise.all(
      [...this.entries.entries()]
        .filter(([, entry]) => entry.identity !== null)
        .map(([sessionId]) => this.syncComputer(sessionId, options)),
    );
  }
  private async computerCall(sessionId: string, command: { type: string; [key: string]: unknown }) {
    if (!this.options.computerRpc) return null;
    return this.options.computerRpc(sessionId, command);
  }
  async executeUi(
    raw: ComputerUseUiCommand,
    options?: { validated?: boolean },
  ): Promise<ComputerUseUiResult> {
    const command = options?.validated ? raw : computerUseUiCommandSchema.parse(raw);
    if (this.disposed) return { kind: "ok" };
    if (command.action === "clearBrowsingData") {
      await this.browserProfiles.clear(async () => {
        await Promise.all([...this.entries].map(([id, entry]) => {
          entry.host.purge(id);
          return entry.phase === "active" ? this.takeover(id) : undefined;
        }));
      });
      return { kind: "ok" };
    }
    // Cua installation and preview are Main facts; they never mount a page.
    if (isCuaCommand(command)) {
      const handled = await this.options.cuaUi?.(command);
      if (handled) return handled;
      return { kind: "ok" };
    }
    const layoutVersion =
      command.action === "layout" && (this.uiSession === undefined || command.sessionId === this.uiSession)
        ? ++this.layoutVersion : null;
    const needsWorkspace = command.action === "navigate" || command.action === "createTarget"
      ? !!command.url && isWorkspaceHtmlInput(command.url)
      : command.action !== "layout" && command.action !== "activateTarget" &&
        command.action !== "closeTarget" && command.action !== "chromeAction" &&
        command.action !== "snapshot";
    const owner = "sessionId" in command && command.sessionId
      ? await this.options.ownedSession(command.sessionId, needsWorkspace)
      : undefined;
    if (command.action === "layout") {
      if (
        layoutVersion !== this.layoutVersion ||
        (this.uiSession !== undefined && command.sessionId !== this.uiSession)
      )
        return {
          kind: "snapshot",
          snapshot: this.snapshot(this.uiSession ?? this.layout.sessionId),
        };
      const bounds = command.bounds
        ? {
            x: Math.round(command.bounds.x),
            y: Math.round(command.bounds.y),
            width: Math.max(0, Math.round(command.bounds.width)),
            height: Math.max(0, Math.round(command.bounds.height)),
          }
        : null;
      const next = {
        sessionId: command.sessionId,
        visible: command.visible,
        overlay: command.overlay,
        bounds,
      };
      const changed = JSON.stringify(this.layout) !== JSON.stringify(next);
      if (changed) {
        this.layout = next;
        this.syncViews();
      }
      const snapshot = this.snapshot(command.sessionId);
      if (changed) this.options.publish(snapshot);
      return { kind: "snapshot", snapshot };
    }
    if (command.action === "snapshot")
      return { kind: "snapshot", snapshot: this.snapshot(command.sessionId) };
    if (command.action === "setDesktopEnabled") {
      let failure: unknown;
      try { this.desktop.setEnabled(command.enabled); }
      catch (error) {
        failure = error;
        if (this.options.hostDiagnostics) this.recordPermissionFailure(randomUUID());
      }
      // A failed save must not leave an active worker with the old permission.
      try {
        if (!command.enabled) {
          for (const wait of [...this.permissionWaits.values()]) wait.settle(false);
          await this.finishPermissionInteraction();
        } else await this.syncActiveComputers();
      } catch (error) { failure ??= error; }
      finally { this.publish(this.layout.sessionId); }
      if (failure !== undefined) throw failure;
      return { kind: "ok" };
    }
    if (command.action === "refreshDesktop") {
      if (command.sessionId) await this.refreshDesktop(command.sessionId);
      const snapshot = this.snapshot(command.sessionId);
      if (this.uiSession === undefined || this.uiSession === command.sessionId)
        this.options.publish(snapshot);
      return { kind: "snapshot", snapshot };
    }
    if (command.action === "desktopPermissionDialog") {
      this.permissionDialogVisible = command.visible;
      this.syncViews();
      return { kind: "ok" };
    }
    if (command.action === "checkDesktopPermissions") {
      await this.checkPermissions();
      if (!this.permissionRequest && this.permissions.interaction) await this.finishPermissionInteraction();
      return { kind: "snapshot", snapshot: this.snapshot(this.uiSession ?? this.layout.sessionId) };
    }
    if (command.action === "finishDesktopPermissionSetup") {
      await this.finishPermissionInteraction();
      return { kind: "ok" };
    }
    if (command.action === "continueDesktopAfterPermissions" || command.action === "deferDesktopPermissions") {
      const wait = this.permissionWaits.get(command.sessionId);
      if (!wait || wait.identity.id !== command.waitId || wait.identity.runId !== command.runId ||
          wait.identity.generation !== command.generation || this.current(command.sessionId)?.runId !== command.runId)
        throw new ComputerUseError("CANCELLED", "权限等待已过期，请重新发起电脑操作。");
      if (command.action === "deferDesktopPermissions") {
        wait.settle(false);
        this.desktop.takeover(command.sessionId);
        if (!this.permissionWaits.size) await this.finishPermissionInteraction();
      } else {
        if (this.permissionRequest) throw new ComputerUseError("INVALID_REQUEST", "请先完成系统授权请求。");
        await this.finishPermissionInteraction();
        await this.checkPermissions();
        if (!this.confirmSystemPermissions(command.sessionId))
          throw new ComputerUseError("UNAUTHORIZED", "系统权限尚未授予，请完成屏幕录制和辅助功能授权后重试。");
        const probe = await this.computerCall(command.sessionId, { type: "bosagent_computer_probe" });
        const capabilities = computerDesktopCapabilitySchema.parse(
          probe && typeof probe === "object" && "capabilities" in probe ? probe.capabilities : null,
        );
        if (this.permissionWaits.get(command.sessionId) !== wait ||
            this.desktop.context(command.sessionId).generation !== command.generation)
          throw new ComputerUseError("CANCELLED", "权限等待已过期。");
        if (!desktopCapabilityReady(capabilities)) {
          this.systemPermissionsConfirmed.delete(command.sessionId);
          await this.syncComputer(command.sessionId).catch(() => {});
          throw new ComputerUseError(
            "UNAUTHORIZED",
            `当前任务的电脑执行端尚未就绪（系统权限检查：屏幕录制 ${this.permissions.screenCapture}、辅助功能 ${this.permissions.accessibility}；执行端 ${capabilities.backend}：屏幕录制 ${capabilities.capturePermission}/${capabilities.capture ? "可用" : "不可用"}、辅助功能 ${capabilities.axPermission}/${capabilities.ax ? "可用" : "不可用"}、输入 ${capabilities.inputPermission}/${capabilities.input ? "可用" : "不可用"}）。执行端状态来自当前 OMP 进程；如果系统权限已经授予，请退出并重新打开 BosAgent 后重试。`,
          );
        }
        this.desktop.permissionsReady(command.sessionId);
        await this.syncComputer(command.sessionId);
        wait.settle(true);
      }
      await this.syncComputer(command.sessionId);
      this.publishPermissions();
      return { kind: "ok" };
    }
    if (command.action === "requestDesktopPermission") return this.startPermissionRequest(command.permission);
    if (command.action === "openDesktopPermissionSettings") {
      if (this.platform !== "darwin" || !this.options.openDesktopPermissionSettings)
        throw new ComputerUseError("INVALID_REQUEST", "系统权限快捷入口目前不可用。");
      if (!this.permissionInteractionDone) await this.beginPermissionInteraction();
      try { await this.options.openDesktopPermissionSettings(command.permission); }
      catch (error) { await this.finishPermissionInteraction(); throw error; }
      return { kind: "ok" };
    }
    if (command.action === "desktopPreview") {
      const expected = this.desktop.projection(command.sessionId).previewToken;
      const runId = this.desktop.context(command.sessionId).runId;
      const preview = await this.computerCall(command.sessionId, {
        type: "bosagent_computer_preview",
      });
      if (!expected || !runId || this.desktop.context(command.sessionId).runId !== runId ||
          this.desktop.projection(command.sessionId).previewToken !== expected ||
          !preview || typeof preview !== "object" || !("token" in preview) || preview.token !== expected ||
          !("runId" in preview) || preview.runId !== runId)
        return { kind: "ok" };
      const data =
        preview &&
        typeof preview === "object" &&
        "data" in preview &&
        typeof preview.data === "string"
          ? preview.data
          : "";
      const mimeType =
        preview &&
        typeof preview === "object" &&
        "mimeType" in preview &&
        preview.mimeType === "image/jpeg"
          ? "image/jpeg"
          : "image/png";
      if (!data) return { kind: "ok" };
      return {
        kind: "artifact",
        preview: { mimeType, dataUrl: `data:${mimeType};base64,${data}` },
      };
    }
    if (
      command.action === "desktopTakeover" ||
      command.action === "desktopResume"
    ) {
      if (command.action === "desktopTakeover") {
        this.permissionWaits.get(command.sessionId)?.settle(false);
        // Ownership epoch must be read before takeover invalidates it.
        const owner = this.desktop.owner(command.sessionId);
        this.desktop.takeover(command.sessionId);
        await this.notifyCua({
          kind: "takeover",
          sessionId: command.sessionId,
          ...(owner ? { runId: owner.runId, epoch: owner.epoch } : {}),
        });
      }
      if (command.action === "desktopResume") {
        this.desktop.resume(command.sessionId);
        await this.notifyCua({ kind: "resume", sessionId: command.sessionId });
      }
      await this.syncComputer(command.sessionId);
      this.publish(command.sessionId);
      return { kind: "ok" };
    }
    const entry = await this.entry(command.sessionId, owner);
    if (command.action === "takeover") {
      await this.takeover(command.sessionId);
      return { kind: "ok" };
    }
    if (command.action === "resume") {
      await this.resume(command.sessionId);
      return { kind: "ok" };
    }
    if (command.action === "previewArtifact") {
      const artifact = this.artifacts.read(
        command.sessionId,
        command.artifactId,
      );
      if (!artifact)
        throw new ComputerUseError("INVALID_REQUEST", "截图不存在。");
      return {
        kind: "artifact",
        preview: {
          mimeType: artifact.mimeType,
          dataUrl: `data:${artifact.mimeType};base64,${artifact.bytes.toString("base64")}`,
        },
      };
    }
    const page = entry.activeTargetId
      ? entry.host.findTarget(command.sessionId, entry.activeTargetId)
      : entry.host.firstPage(command.sessionId);
    if (command.action === "activateTarget") {
      if (!entry.host.findTarget(command.sessionId, command.targetId))
        throw new ComputerUseError("TARGET_CLOSED", "浏览器标签已关闭。");
      entry.activeTargetId = command.targetId;
    }
    if (command.action === "closeTarget") {
      entry.host.closeTarget(command.sessionId, command.targetId);
      if (entry.activeTargetId === command.targetId)
        entry.activeTargetId =
          entry.host.firstPage(command.sessionId)?.targetId ?? null;
    }
    if (command.action === "navigate" || command.action === "createTarget") {
      if (needsWorkspace) entry.manual = { ...entry.manual, ...owner! };
      let navigationTarget = entry.activeTargetId;
      try {
        entry.error = null;
        const target = command.url ? resolveBrowseTarget(command.url, entry.manual.executionCwd) : null;
        if (target && target.protocol !== "file:")
          this.grants.rememberManualVisit(command.sessionId, target);
        if (command.action === "navigate" && page && target) {
          await loadManualPage(page, { url: target.href }, () => this.publish(command.sessionId));
        } else {
          await entry.host.createTarget(entry.manual, target?.href ?? "about:blank",
            undefined, undefined, (id) => { entry.activeTargetId = navigationTarget = id; });
        }
      } catch (error) {
        if (!command.url) throw error;
        if (entry.activeTargetId === navigationTarget &&
            !(error instanceof Error && "code" in error && error.code === "ERR_ABORTED"))
          entry.error = "无法打开该网址或工作目录中的 HTML。";
      }
    }
    if (command.action === "chromeAction" && page) {
      const contents = page.view.webContents;
      switch (command.chrome) {
        case "back":
          if (contents.navigationHistory.canGoBack())
            contents.navigationHistory.goBack();
          break;
        case "forward":
          if (contents.navigationHistory.canGoForward())
            contents.navigationHistory.goForward();
          break;
        case "reload":
          contents.reload();
          break;
        case "stop":
          contents.stop();
          break;
      }
    }
    if (command.action === "openExternal") {
      if (!page)
        throw new ComputerUseError("TARGET_CLOSED", "没有可打开的页面。");
      const target = resolveBrowseTarget(
          page.view.webContents.getURL(),
          owner!.executionCwd,
        );
      if (target.filePath) await this.options.openPath(target.filePath);
      else await this.options.openExternal(target.href);
    }
    this.syncViews();
    this.publish(command.sessionId);
    return { kind: "snapshot", snapshot: this.snapshot(command.sessionId) };
  }
  captureImages(
    sessionId: string,
    callId: string,
    images: Array<{
      mimeType: "image/png" | "image/jpeg" | "image/webp";
      data: string;
    }>,
  ): string | null {
    const identity = this.current(sessionId);
    if (!identity) return null;
    let first: string | null = null;
    for (const image of images) {
      try {
        assertBrowserIdentity(identity, this.current(sessionId));
        const raw = Buffer.from(image.data, "base64");
        const bytes = image.mimeType === "image/webp" ? undefined : raw;
        if (!bytes) throw Error("Native screenshot cannot be decoded");
        const saved = this.artifacts.save(
          sessionId,
          identity.runId,
          callId,
          bytes,
          image.mimeType === "image/webp" ? "image/png" : image.mimeType,
        );
        first ??= saved.artifactId;
      } catch {
        const entry = this.entries.get(sessionId);
        if (entry) {
          entry.error = "无法保存原生截图，或截图已超出本回合上限。";
          this.publish(sessionId);
        }
      }
    }
    return first;
  }
  async stopRun(sessionId: string, closePages = false) {
    const entry = this.entries.get(sessionId);
    if (closePages && entry) {
      entry.restoreController.abort();
      entry.host.purge(sessionId);
    }
    if (entry?.identity)
      await this.endRun(
        sessionId,
        entry.identity.runId,
        entry.identity.generation,
        !closePages,
      );
    if (closePages && entry) {
      entry.host.purge(sessionId);
      entry.activeTargetId = null;
      this.publish(sessionId);
    }
  }
  async purgeSession(sessionId: string) {
    this.systemPermissionsConfirmed.delete(sessionId);
    const entry = this.entries.get(sessionId);
    if (entry?.identity)
      await this.endRun(
        sessionId,
        entry.identity.runId,
        entry.identity.generation,
      );
    if (entry) {
      await entry.peer.dispose();
      entry.host.dispose();
      this.entries.delete(sessionId);
    }
    this.approvals.cancel(sessionId);
    this.historyCalls.delete(sessionId);
    this.artifacts.purgeSession(sessionId);
    await this.browserProfiles.forgetSession(sessionId);
    this.syncViews();
    this.publish(this.layout.sessionId);
  }
  waitForRunEnd(sessionId: string) {
    return this.entries.get(sessionId)?.operation ?? Promise.resolve();
  }
  private recordCleanupFailure(operationId: string | undefined, scope: DiagnosticsScope = {}): void {
    if (!operationId) return;
    try {
      this.options.hostDiagnostics?.recordFailure({ ...scope, hostOperationId: operationId }, {
        operationId, boundary: "browser_cleanup", outcome: "failed", reasonCode: "unknown",
      });
    } catch { /* Cleanup results do not depend on diagnostic availability. */ }
  }
  async closeWindow(): Promise<void> {
    const operationId = this.options.hostDiagnostics ? randomUUID() : undefined;
    try {
      this.views.closeWindow();
      const jobs = [...this.entries].map(([id, entry]) => {
        const identity = entry.identity;
        const scope = operationId ? {
          sessionId: diagnosticsSessionReference(id),
          ...(identity ? { runId: diagnosticsRunReference(identity.runId), generation: identity.generation } : {}),
        } : undefined;
        const stopped = this.stopRun(id, true).catch(() => {
          this.recordCleanupFailure(operationId, scope);
        });
        entry.host.purge(id);
        return stopped;
      });
      this.selectUiSession(null);
      await Promise.allSettled(jobs);
    } catch (error) {
      this.recordCleanupFailure(operationId);
      throw error;
    }
  }
  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.permissionLifetime.abort();
    for (const wait of [...this.permissionWaits.values()]) wait.settle(false);
    await this.finishPermissionInteraction().catch(() => {});
    this.views.disposeOverlay();
    for (const [id, entry] of this.entries) {
      entry.restoreController.abort();
      entry.host.purge(id);
    }
    await Promise.allSettled(
      [...this.entries].map(async ([id, entry]) => {
        try {
          if (entry.identity)
            await this.endRun(
              id,
              entry.identity.runId,
              entry.identity.generation,
              false,
            );
        } finally {
          await entry.peer.dispose();
          entry.host.dispose();
        }
      }),
    );
    this.approvals.dispose();
    this.entries.clear();
    await this.views.waitForOverlay();
    await this.relay.dispose();
  }
}
