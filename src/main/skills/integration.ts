import { dialog, shell, type BrowserWindow } from "electron";
import { realpath } from "node:fs/promises";
import { SkillService } from "./service";
import { SkillToolBridge } from "./tool-bridge";
import { IPC_CHANNELS } from "../../shared/channels";
import type { OmpDesktopProjection } from "../omp/desktop-projection";
import type { HostDiagnosticsAdapter } from "../diagnostics/host-adapter";
import { CUA_GUIDE_SKILL } from "../computer-use/agent-policy";

export async function createSkillIntegration(
  hostRoot: string,
  desktop: OmpDesktopProjection,
  window: () => BrowserWindow | null | undefined,
  diagnostics?: HostDiagnosticsAdapter,
  /**
   * Whether this session will actually receive the Cua `computer` tool. The
   * backend is assembled after this service, so the answer is read lazily per
   * session and only ever decides which guide is materialized.
   */
  desktopGuide: () => boolean = () => false,
) {
  const project = async (sessionId: string) => {
    const record = await desktop.index.get(sessionId);
    if (!record || record.kind === "chat" || record.archivedAt) return null;
    const summary = (await desktop.workspace({ action: "list" })).sessions.find(
      (session) => session.id === sessionId,
    );
    return summary?.hasWorkspace
      ? realpath(record.cwd).catch(() => null)
      : null;
  };
  const service = new SkillService({
    hostRoot,
    diagnostics,
    project,
    chooseDirectory: async () => {
      const owner = window();
      if (!owner || owner.isDestroyed()) return null;
      const result = await dialog.showOpenDialog(owner, {
        properties: ["openDirectory"],
      });
      return result.canceled ? null : (result.filePaths[0] ?? null);
    },
    reveal: (path) => shell.showItemInFolder(path),
    changed: () => {
      const target = window();
      if (target && !target.isDestroyed())
        target.webContents.send(IPC_CHANNELS.event, { type: "skillsChanged" });
    },
  });
  const bridge = new SkillToolBridge(service);
  await bridge.start();
  return {
    service,
    bridge,
    shortcutContext: async (ids: readonly string[], sessionId: string) =>
      service.store.shortcutContext(ids, await project(sessionId)),
    prepareRuntime: async (
      id: string,
      executionCwd: string,
      directory: string,
      access?: { permissionProfile: "default" | "ask" | "plan"; canAct: boolean },
    ) => {
      const cwd = await project(id);
      const frozen = await desktop.expertSnapshot(id);
      return service.store.prepareRuntime(
        cwd,
        directory,
        executionCwd,
        frozen?.skills.map((skill) => skill.slug),
        // The desktop guide is only useful, and only correct, when the Cua
        // backend is the one handling `computer`.
        desktopGuide() && access?.permissionProfile === "default" && access.canAct
          ? [CUA_GUIDE_SKILL]
          : [],
      );
    },
    close: () => bridge.close(),
  };
}
