import { lstat, realpath, rename, mkdir, rmdir } from "node:fs/promises";
import { dirname, join, relative, isAbsolute, sep } from "node:path";
import { randomUUID } from "node:crypto";
import {
  projectFolderRenameParams,
  type ProjectFolderRenameParams,
} from "../../shared/project-folder-rename";
import { pinTargetKey } from "../../shared/workspace";
import type { DesktopState } from "./desktop-state";
import type { OmpSessionIndexStore } from "./session-index";
import type { HostDiagnosticsAdapter } from "../diagnostics/host-adapter";

/** Physical sibling rename. Caller serializes project operations; never grants the parent to OMP. */
export async function renameProjectFolder(options: {
  sessionId: string;
  canCommit: () => boolean;
  params: ProjectFolderRenameParams;
  state: DesktopState;
  index: OmpSessionIndexStore;
  protectedRoots: string[];
  isBusy(id: string): boolean;
  reserveIdle(id: string, task: () => Promise<void>): Promise<void>;
  stopSession(id: string): Promise<void>;
  updateState(update: (state: DesktopState) => DesktopState): Promise<unknown>;
  diagnostics?: Pick<HostDiagnosticsAdapter, "recordFailure">;
}): Promise<{ cwd: string; previousCwd: string; finishTurn: true }> {
  const operationId = randomUUID();
  try {
    const params = projectFolderRenameParams.parse(options.params);
    const records = await options.index.list();
    const source = records.find((item) => item.sessionId === options.sessionId);
    if (
      !source ||
      options.state.sessionMeta[source.sessionId]?.systemWorkspace ||
      source.kind === "chat" ||
      source.archivedAt ||
      source.permissionProfile !== "default"
    )
      throw new Error("当前会话不能修改项目文件夹。");
    const previousCwd = await realpath(source.cwd);
    if (source.cwd !== params.expectedCwd || previousCwd !== source.cwd)
      throw new Error("项目路径已变化，请重新确认改名目标。");
    const cwd = join(dirname(previousCwd), params.name);
    if (cwd === previousCwd || dirname(previousCwd) === previousCwd)
      throw new Error("请输入新的文件夹名称。");
    const contains = (parent: string, child: string) => {
      const path = relative(parent, child);
      return (
        path === "" ||
        (path !== ".." && !path.startsWith(".." + sep) && !isAbsolute(path))
      );
    };
    if (
      options.protectedRoots.some(
        (path) => contains(previousCwd, path) || contains(path, previousCwd),
      )
    )
      throw new Error("不能修改应用运行数据或资源目录。");
    if (!(await lstat(previousCwd)).isDirectory())
      throw new Error("项目文件夹不可访问。");
    const affected = records.filter(
      (item) => item.kind !== "chat" && contains(previousCwd, item.cwd),
    );
    if (
      affected.some((item) => item.cwd !== previousCwd) ||
      options.state.namedProjects.some(
        (item) =>
          item.cwd &&
          item.cwd !== previousCwd &&
          contains(previousCwd, item.cwd),
      )
    )
      throw new Error("目录中包含其他项目或会话，请先解除关联。");
    for (const record of affected) {
      if (record.worktree)
        throw new Error("请先处理项目中的隔离工作区，再修改文件夹名称。");
      if (
        record.sessionId !== source.sessionId &&
        options.isBusy(record.sessionId)
      )
        throw new Error("请先停止项目中其他正在运行的会话，再修改文件夹名称。");
    }
    const siblings = affected.filter(
      (item) => item.sessionId !== source.sessionId,
    );
    const commit = async (offset: number): Promise<void> => {
      const sibling = siblings[offset];
      if (sibling)
        return options.reserveIdle(sibling.sessionId, () => commit(offset + 1));
      try {
        await lstat(cwd);
        throw new Error("目标文件夹已存在，请使用其他名称。");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      for (const item of siblings) await options.stopSession(item.sessionId);
      if (!options.canCommit())
        throw new Error("改名操作已取消，请重新发送请求。");
      await renameDirectoryExclusive(previousCwd, cwd);
      let indexed = false;
      try {
        await options.index.setCwds(
          affected.map((item) => item.sessionId),
          cwd,
        );
        indexed = true;
        await options.updateState((state) => ({
          ...state,
          namedProjects: state.namedProjects.map((item) =>
            item.cwd === previousCwd ? { ...item, cwd } : item,
          ),
          projects: [
            ...new Set(
              state.projects.map((item) => (item === previousCwd ? cwd : item)),
            ),
          ],
          hiddenProjects: state.hiddenProjects.map((item) =>
            item === previousCwd ? cwd : item,
          ),
          defaultCwd: state.defaultCwd === previousCwd ? cwd : state.defaultCwd,
          preferences:
            state.preferences.defaultProject.kind === "directory" &&
            state.preferences.defaultProject.cwd === previousCwd
              ? {
                  ...state.preferences,
                  defaultProject: { kind: "directory", cwd },
                }
              : state.preferences,
          pins: [
            ...new Map(
              state.pins
                .map((pin) =>
                  pin.kind === "folder" && pin.cwd === previousCwd
                    ? { ...pin, cwd }
                    : pin,
                )
                .map((pin) => [pinTargetKey(pin), pin]),
            ).values(),
          ],
        }));
      } catch (error) {
        // Keep the filesystem and host bindings on the old identity on failed commit.
        await renameDirectoryExclusive(cwd, previousCwd);
        if (indexed)
          await options.index.setCwds(
            affected.map((item) => item.sessionId),
            previousCwd,
          );
        throw error;
      }
    };
    await commit(0);
    return { cwd, previousCwd, finishTurn: true };
  } catch (error) {
    try {
      options.diagnostics?.recordFailure(
        { hostOperationId: operationId },
        {
          operationId,
          boundary: "projection",
          outcome: "failed",
          reasonCode: "unknown",
        },
      );
    } catch {}
    throw error;
  }
}

/** Reserve a previously absent POSIX target so a concurrent mkdir cannot be overwritten. */
async function renameDirectoryExclusive(
  source: string,
  target: string,
): Promise<void> {
  if (process.platform === "win32") {
    // Windows does not replace an existing target directory.
    await rename(source, target);
    return;
  }
  await mkdir(target, { mode: 0o700 });
  const reservation = await lstat(target);
  try {
    await rename(source, target);
  } catch (error) {
    const remaining = await lstat(target).catch(() => null);
    if (
      remaining?.ino === reservation.ino &&
      remaining?.dev === reservation.dev
    )
      await rmdir(target).catch(() => {});
    throw error;
  }
}
