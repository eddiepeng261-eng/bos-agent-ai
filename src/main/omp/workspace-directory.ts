import { isPrivateDataDirectory } from "./workspace-path-policy";
import { realpath, stat } from "node:fs/promises";
import { parseUserFacingError, UserFacingError } from "../../shared/user-error";

export async function requireWorkspaceDirectory(
  path: string,
  privateRoot?: string,
): Promise<string> {
  try {
    const cwd = await realpath(path);
    if (!(await stat(cwd)).isDirectory())
      throw Object.assign(new Error("Not a directory"), { code: "ENOTDIR" });
    if (privateRoot && isPrivateDataDirectory(privateRoot, cwd))
      throw new Error("不能把应用数据目录当作工作文件夹。");
    return cwd;
  } catch (error) {
    if (
      ["ENOENT", "ENOTDIR"].includes(
        (error as NodeJS.ErrnoException).code ?? "",
      )
    ) {
      throw missingWorkspaceError(error);
    }
    throw error;
  }
}

export function missingWorkspaceError(cause?: unknown): UserFacingError {
  return new UserFacingError(
    {
      kind: "unavailable",
      outcome: "not_started",
      code: "workspace_missing",
      reason:
        "项目文件夹不存在，暂时无法访问项目文件。可以继续聊天，或在项目菜单中选择“修改文件夹”重新绑定。原绑定路径和聊天记录已保留。",
    },
    cause,
  );
}

/** Missing saved bindings may chat; authorization and other filesystem failures still fail. */
export async function availableWorkspaceDirectory(path: string, privateRoot?: string): Promise<string | undefined> {
  try {
    return await requireWorkspaceDirectory(path, privateRoot);
  } catch (error) {
    if (parseUserFacingError(error)?.code === "workspace_missing") return undefined;
    throw error;
  }
}
