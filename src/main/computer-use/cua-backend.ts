import {
  emptyCuaInstallation,
  type CuaInstallation,
  type CuaPreviewState,
} from "../../shared/cua-computer";
import type { ComputerUseUiResult } from "../../shared/computer-use";
import type { ComputerUseCuaCommand } from "../../shared/cua-ui";
import type { BrowserArtifactStore } from "./artifacts";
import type { DesktopLogSink } from "../desktop-log";
import { CuaDiagnostics } from "./cua-diagnostics";
import { CuaPermissionRequests } from "./cua-permission-requests";
import { ComputerPreviewService } from "./computer-preview-service";
import { CuaDesktopService, type DesktopCallContext } from "./cua-desktop-service";
import { CuaDriverClient, cuaPlatform } from "./cua-driver";
import type { DesktopControl } from "./desktop-host";
import { CuaToolBridge } from "../omp/computer-tool-bridge";
import {
  CUA_STREAM_TARGET_CHECK_MS,
  CuaPreviewStreamCoordinator,
  type CuaStreamHost,
} from "./cua-preview-stream";

export type CuaBackend = {
  driver: CuaDriverClient;
  desktop: CuaDesktopService;
  bridge: CuaToolBridge;
  preview: ComputerPreviewService;
  start(): Promise<void>;
  installation(): Promise<CuaInstallation>;
  facts(sessionId: string | null): { cuaPreview: CuaPreviewState | null };
  approveForeground(sessionId: string, processGeneration: string, toolCallId: string, input: unknown): void;
  handleUi(command: ComputerUseCuaCommand): Promise<ComputerUseUiResult | null>;
  adopt(sessionId: string, callId: string, images: Array<{ mimeType: "image/png" | "image/jpeg" | "image/webp"; data: string }>): string | null;
  dispose(): Promise<void>;
};

/**
 * Assembly for the Cua desktop backend. Chosen once at startup; a request never
 * switches backends and a missing Driver never falls back to the native path.
 */
export function createCuaBackend(options: {
  control: DesktopControl;
  artifacts: BrowserArtifactStore;
  resolveContext: (
    sessionId: string,
    processGeneration: string,
    toolCallId: string,
  ) => DesktopCallContext | null;
  republish: (sessionId: string | null) => void;
  platform?: NodeJS.Platform;
  /** Present only where a trusted main window and Electron session exist. */
  streamHost?: CuaStreamHost;
  now?: () => number;
  log?: Pick<DesktopLogSink, "record">;
}): CuaBackend {
  const platform = options.platform ?? process.platform;
  const diagnostics = options.log ? new CuaDiagnostics(options.log) : undefined;
  const driver = new CuaDriverClient({ platform, ...(diagnostics ? { run: diagnostics.wrap() } : {}) });
  const permissionLifetime = new AbortController();
  const permissions = new CuaPermissionRequests({
    platform, log: options.log,
    granted: async target => {
      if (target === "bosagent") return options.streamHost?.screenPermission?.() === true;
      const report = await driver.inspect(permissionLifetime.signal);
      return report.systemPermissions?.accessibility === true && report.systemPermissions.screenRecording === true;
    },
    request: async target => {
      if (target === "driver") {
        await driver.requestPermissions(permissionLifetime.signal);
        // macOS grants can require a new process. Only retire our idle private
        // daemon; never stop the shared service used by the grant guide.
        const stopped = await driver.stopOwnedService();
        if (!stopped.confirmed) throw new Error("系统权限请求已返回，但电脑执行端未能停止，请重启 BosAgent 后重试。");
        return;
      }
      if (!options.streamHost?.requestScreenPermission) throw new Error("BosAgent 录屏权限请求暂不可用。");
      await options.streamHost.requestScreenPermission();
    },
    begin: () => options.control.beginSystemPermissionSetup(),
    end: () => options.control.setPermissionInteraction(false),
  });
  const desktop = new CuaDesktopService({
    driver,
    control: options.control,
    artifacts: options.artifacts,
    trace: diagnostics,
  });
  const bridge = new CuaToolBridge(desktop, options.resolveContext);
  // A holder breaks the construction cycle: the coordinator validates against
  // the preview entry, and the preview invalidates the coordinator's grant.
  const previewRef: { current: ComputerPreviewService | null } = { current: null };
  const stream = new CuaPreviewStreamCoordinator({
    host: options.streamHost,
    now: options.now,
    validate: (target) =>
      previewRef.current?.streamTarget(target.sessionId, target.previewId, target.ownerEpoch)
        ?.windowId === target.windowId,
  });
  const preview = new ComputerPreviewService({
    driver,
    control: options.control,
    desktop,
    publish: (_state, sessionId) => options.republish(sessionId),
    nativeStream: !!options.streamHost && platform === "darwin",
    invalidateStream: (previewId) => stream.invalidate(previewId),
  });
  previewRef.current = preview;
  // Ownership loss (stop, takeover, revoke, release) ends the preview in Main;
  // the model's own `finish` is a convenience, never a requirement.
  desktop.setPreviewHost(preview);
  options.control.onOwnershipLost((sessionId) => preview.finish(sessionId));

  let cached: CuaInstallation | null = null;
  let identity = "";
  let revision = 0;
  let inflight: Promise<CuaInstallation> | null = null;
  let targetTimer: ReturnType<typeof setInterval> | null = null;

  const installation = async (): Promise<CuaInstallation> => {
    // Read-only, single-flight, no polling. A repeated read re-checks once and
    // only bumps the revision when the detected installation actually changed.
    inflight ??= driver
      .inspect()
      .then((report) => {
        const next = `${report.driverPath ?? ""}|${report.version ?? ""}|${report.status}`;
        if (next !== identity) {
          identity = next;
          revision += 1;
        }
        cached = {
          platform: cuaPlatform(platform),
          status: report.status,
          ...(report.version ? { version: report.version } : {}),
          ...(report.driverPath ? { driverPath: report.driverPath } : {}),
          checkedAt: new Date().toISOString(),
          configurationRevision: revision,
          ...(report.reasonCode ? { reasonCode: report.reasonCode } : {}),
          // Grants and the desktop session are their own facts; a fresh read
          // reports them separately from detection.
          systemPermissions: report.systemPermissions ?? null,
          bosagentScreenRecording: platform === "darwin" ? options.streamHost?.screenPermission?.() ?? null : null,
          session: report.session ?? null,
        };
        return cached;
      })
      .catch(() => {
        cached = {
          ...emptyCuaInstallation(platform, revision),
          status: "needs_attention",
          checkedAt: new Date().toISOString(),
          reasonCode: "inspect_failed",
          bosagentScreenRecording: platform === "darwin" ? options.streamHost?.screenPermission?.() ?? null : null,
          // Even a failed read keeps the session fact: it explains why no
          // Driver work is possible on this host at all.
          session: driver.sessionState(),
        };
        return cached;
      })
      .finally(() => {
        inflight = null;
      });
    return inflight;
  };

  return {
    driver,
    desktop,
    bridge,
    preview,
    async start() {
      await bridge.start().catch(() => undefined);
      void installation();
      // A live stream must notice a closed window or lost ownership without
      // asking the renderer for a frame. checkTargets skips hidden entries.
      targetTimer ??= setInterval(() => preview.checkTargets(), CUA_STREAM_TARGET_CHECK_MS);
      (targetTimer as unknown as { unref?: () => void }).unref?.();
    },
    installation,
    approveForeground(sessionId, processGeneration, toolCallId, input) {
      const ctx = options.resolveContext(sessionId, processGeneration, toolCallId);
      if (!ctx) throw new Error("前台操作请求已失效。");
      desktop.approveForeground(ctx, input);
    },
    facts(sessionId) {
      return { cuaPreview: sessionId ? preview.state(sessionId) : null };
    },
    async handleUi(command) {
      switch (command.action) {
        case "cuaInstallation":
          return { kind: "cuaInstallation", installation: await installation() };
        case "requestCuaPermission":
          return { kind: "cuaPermissionRequest", status: await permissions.request(command.target) };
        case "attachCuaPreview":
          if (!preview.attach(command.sessionId, command.previewId, command.viewerId)) return null;
          options.republish(command.sessionId);
          return { kind: "ok" };
        case "detachCuaPreview":
          if (!preview.detach(command.sessionId, command.previewId, command.viewerId)) return null;
          options.republish(command.sessionId);
          return { kind: "ok" };
        case "dismissCuaPreview":
          if (!preview.dismiss(command.sessionId, command.previewId)) return null;
          return { kind: "ok" };
        case "cuaPreviewFrame": {
          const frame = await preview.frame(
            command.sessionId,
            command.previewId,
            command.ownerEpoch,
          );
          return { kind: "cuaPreviewFrame", frame };
        }
        case "prepareCuaPreviewStream": {
          const target = preview.streamTarget(
            command.sessionId,
            command.previewId,
            command.ownerEpoch,
          );
          // Report why no live stream is possible. A silent `granted: false`
          // makes a permanent downgrade look like a temporary hiccup, which is
          // exactly the difference between "cannot stream" and "will retry".
          const reason = options.streamHost?.captureAllowed?.() === false
            ? "permission_denied" as const
            : !target
              ? "prepare_failed" as const
              : undefined;
          const granted = target && !reason
            ? stream.prepare({
                sessionId: command.sessionId,
                previewId: command.previewId,
                ownerEpoch: command.ownerEpoch,
                windowId: target.windowId,
              })
            : false;
          return { kind: "cuaPreviewStreamGrant", granted, ...(reason ? { reason } : {}) };
        }
        case "fallbackCuaPreview": {
          stream.invalidate(command.previewId);
          return {
            kind: "cuaPreviewFallback",
            fallback: preview.fallback(
              command.sessionId,
              command.previewId,
              command.ownerEpoch,
              command.reason,
            ),
          };
        }
      }
    },
    adopt: (sessionId, callId, images) => desktop.adoptToolImages(sessionId, callId, images),
    async dispose() {
      permissionLifetime.abort();
      if (targetTimer) clearInterval(targetTimer);
      targetTimer = null;
      stream.invalidate();
      preview.dispose();
      await desktop.dispose().catch(() => undefined);
      await bridge.close().catch(() => undefined);
    },
  };
}
