import type { Workspace, WorkspaceCommand } from "../../shared/workspace";
import type { FolderTrustResult } from "../../shared/folder-trust";

export type ProjectEditTarget = {
  projectId: string | null;
  name: string;
  cwd: string | null;
  sourceFolders?: readonly string[];
};
/** Commit explicit edits only; advance the baseline after each confirmed host commit. */
export async function saveProjectEdit(options: {
  baseline: ProjectEditTarget;
  name: string;
  cwd: string | null;
  command: (command: WorkspaceCommand) => Promise<Workspace | undefined>;
  committed: (target: ProjectEditTarget) => void;
  failed: string;
  nameFailed: string;
  sourceFolders?: readonly string[];
  trustDirectory?: (path: string) => Promise<Extract<FolderTrustResult, { status: "trusted" | "confirmed" }> | null>;
  discardConfirmation?: (id: string) => Promise<unknown>;
}) {
  let baseline = options.baseline;
  const previousFolders = baseline.sourceFolders ?? (baseline.cwd ? [baseline.cwd] : []);
  if (
    options.sourceFolders &&
    (!baseline.projectId ||
      options.cwd !== baseline.cwd ||
      JSON.stringify(options.sourceFolders) !==
        JSON.stringify(
          baseline.sourceFolders ?? (baseline.cwd ? [baseline.cwd] : []),
        ))
  ) {
    const folderConfirmations: string[] = [];
    let saved: Workspace | undefined;
    try {
      const folders = new Set<string>();
      let primaryCwd = options.cwd;
      for (const path of options.sourceFolders) {
        const needsTrust = !previousFolders.includes(path) ||
          (path === options.cwd && path !== baseline.cwd);
        if (!needsTrust || !options.trustDirectory) {
          folders.add(path);
          continue;
        }
        const trusted = await options.trustDirectory(path);
        if (!trusted) return false;
        if (trusted.status === "confirmed") folderConfirmations.push(trusted.id);
        folders.add(trusted.path);
        if (path === options.cwd) primaryCwd = trusted.path;
      }
      saved = await options.command({
        action: "editProjectSources",
        projectId: baseline.projectId,
        previousCwd: baseline.cwd,
        name: options.name.trim(),
        folders: [...folders],
        primaryCwd,
        expectedFolders: [...previousFolders],
        ...(baseline.projectId ? { expectedName: baseline.name } : {}),
        ...(folderConfirmations.length ? { folderConfirmations } : {}),
      });
    } finally {
      if (!saved && options.discardConfirmation)
        await Promise.all(folderConfirmations.map(options.discardConfirmation));
    }
    if (!saved) throw new Error(options.failed);
    const project = saved.namedProjects.find(
      (item) => item.id === (baseline.projectId ?? saved.createdProjectId),
    );
    if (!project) throw new Error(options.failed);
    baseline = {
      projectId: project.id,
      name: project.name,
      cwd: project.cwd ?? null,
      sourceFolders: project.sourceFolders,
    };
    options.committed(baseline);
  } else if (!options.sourceFolders && options.cwd !== baseline.cwd) {
    if (!baseline.projectId && !options.cwd) throw new Error(options.failed);
    const saved = await options.command(
      baseline.projectId
        ? {
            action: "bindProjectFolder",
            projectId: baseline.projectId,
            cwd: options.cwd,
          }
        : {
            action: "replaceProjectFolder",
            previousCwd: baseline.cwd!,
            cwd: options.cwd!,
          },
    );
    if (!saved) throw new Error(options.failed);
    const cwd = baseline.projectId
      ? (saved.namedProjects.find(
          (project) => project.id === baseline.projectId,
        )?.cwd ?? null)
      : options.cwd;
    baseline = { ...baseline, cwd };
    options.committed(baseline);
  }
  if (baseline.projectId && options.name.trim() !== baseline.name) {
    const saved = await options.command({
      action: "renameProject",
      projectId: baseline.projectId,
      name: options.name.trim(),
    });
    if (!saved)
      throw new Error(
        baseline !== options.baseline ? options.nameFailed : options.failed,
      );
    options.committed({ ...baseline, name: options.name.trim() });
  }
}
