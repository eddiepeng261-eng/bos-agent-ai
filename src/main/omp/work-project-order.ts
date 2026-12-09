import { randomUUID } from "node:crypto";
import {
  captureDiagnosticErrorChain,
  classifyDiagnosticFailure,
} from "../../shared/diagnostics-failure";
import type { SdkDirectorySnapshot } from "../../shared/sdk-directory";
import { parseUserFacingError } from "../../shared/user-error";
import { splitSessionsByProject, type Workspace, type WorkspaceCommand } from "../../shared/workspace";
import type { HostDiagnosticsAdapter } from "../diagnostics/host-adapter";
import { sdkProjectOrderChanged, sdkProjectOrderUnconfirmed, type SdkProjects } from "../bos-sdk/projects";
import { sdkProjectRow } from "../bos-sdk/project-sync";
import type { DesktopState } from "./desktop-state";

type StateUpdate = (update: (state: DesktopState) => DesktopState) => Promise<void>;

export async function applySdkWorkProjectOrder(options: {
  command: Extract<WorkspaceCommand, { action: "reorderSdkWorkProjects" }>;
  sdk?: SdkProjects;
  view: () => SdkDirectorySnapshot | undefined;
  updateState: StateUpdate;
  reconcile: () => Promise<void>;
  changed: () => void;
  diagnostics?: Pick<HostDiagnosticsAdapter, "recordFailure">;
}) {
  const { sdk, command, diagnostics } = options;
  if (!sdk) throw new Error("SDK projects unavailable");
  const operationId = diagnostics && randomUUID();
  try {
    const result = await sdk.reorderFirstPage(command.chatWork, command.orderedProjectIds, () => {
      const view = options.view();
      if (view?.token !== command.token || view.mode !== command.chatWork || !view.lists.length)
        throw sdkProjectOrderChanged();
    });
    await options.updateState((state) => {
      const previous = new Map(state.namedProjects.map((row) => [row.id, row]));
      const first = result.projects.flatMap((row) => {
        const current = previous.get(row.id);
        if (!current) return [];
        previous.delete(row.id);
        return [sdkProjectRow(row, current)];
      });
      return { ...state, namedProjects: [...first, ...previous.values()] };
    });
    if (result.unconfirmed.length)
      throw sdkProjectOrderUnconfirmed(result.unconfirmed, result.failure);
  } catch (error) {
    if (operationId) {
      try {
        const errorChain = captureDiagnosticErrorChain(error);
        diagnostics.recordFailure({ hostOperationId: operationId }, {
          operationId,
          boundary: "sdk_projects",
          outcome: "failed",
          ...classifyDiagnosticFailure(error),
          ...(errorChain.length > 0 ? { errorChain } : {}),
        });
      } catch {
        /* Diagnostic observers cannot replace the project failure. */
      }
    }
    if (parseUserFacingError(error)?.code === "sdk_project_order_changed")
      await options.reconcile().catch(() => {});
    else
      options.changed();
    throw error;
  }
}

export async function applyWorkProjectMove(options: {
  command: Extract<WorkspaceCommand, { action: "moveWorkProject" }>;
  state: DesktopState;
  snapshot: () => Promise<Workspace>;
  updateState: StateUpdate;
}) {
  const { command, state } = options;
  const snapshot = await options.snapshot();
  const selected = snapshot.sessions.find(
    (item) => item.id === snapshot.current?.summary.id,
  );
  const grouped = splitSessionsByProject(
    snapshot.sessions.filter((item) => item.kind === "work"),
    [
      snapshot.defaultCwd,
      selected && !selected.unbound ? selected.cwd : undefined,
    ],
    snapshot.hiddenProjects,
    snapshot.projects,
    snapshot.namedProjects,
    snapshot.projectSource,
  );
  const keys = grouped.projects.map((p) =>
    p.projectId ? `project:${p.projectId}` : `folder:${p.cwd}`,
  );
  keys.sort((a, b) => {
    const ai = state.projectOrder.indexOf(a),
      bi = state.projectOrder.indexOf(b);
    return (
      (ai < 0 ? Number.MAX_SAFE_INTEGER : ai) -
      (bi < 0 ? Number.MAX_SAFE_INTEGER : bi)
    );
  });
  const from = keys.indexOf(command.source),
    to = keys.indexOf(command.target);
  if (from < 0 || to < 0) throw new Error("Project was not found");
  if (from === to) return;
  keys.splice(from, 1);
  keys.splice(
    keys.indexOf(command.target) + (command.position === "after" ? 1 : 0),
    0,
    command.source,
  );
  await options.updateState((current) => ({ ...current, projectOrder: keys }));
}
