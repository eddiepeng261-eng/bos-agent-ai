import { powerMonitor, powerSaveBlocker, type BrowserWindow } from "electron";
import { IPC_CHANNELS } from "../../shared/channels";
import type { OmpDesktopProjection } from "../omp/desktop-projection";
import type { HostDiagnosticsAdapter } from "../diagnostics/host-adapter";
import type { DesktopLog } from "../desktop-log";
import { KeepAwakeService } from "./service";

/** Electron adapter for the application-owned service, independent of window visibility. */
export async function createKeepAwakeRuntime(options: {
  projection: Pick<OmpDesktopProjection, "preferences">;
  window(): BrowserWindow | null;
  diagnostics?: Pick<HostDiagnosticsAdapter, "recordFailure">;
  log: Pick<DesktopLog, "record">;
}): Promise<KeepAwakeService> {
  const service = new KeepAwakeService({
    blocker: powerSaveBlocker,
    monitor: powerMonitor,
    platform: process.platform,
    enabled: async () => (await options.projection.preferences()).keepAwake,
    publish: snapshot => {
      const window = options.window();
      if (window && !window.isDestroyed())
        window.webContents.send(IPC_CHANNELS.event, { type: "keepAwakeChanged", snapshot });
    },
    onFailure: operationId => options.diagnostics?.recordFailure(
      { hostOperationId: operationId },
      { operationId, boundary: "projection", outcome: "failed", reasonCode: "unknown" },
    ),
    recordOperation: fields => { options.log.record("host.keep-awake", fields); },
  });
  await service.initialize((await options.projection.preferences()).keepAwake);
  return service;
}
