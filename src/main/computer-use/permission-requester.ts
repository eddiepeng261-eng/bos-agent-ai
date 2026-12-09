import { execFile } from "node:child_process";
import { lstat, realpath } from "node:fs/promises";
import { promisify } from "node:util";
import { isAbsolute, relative, sep, join } from "node:path";
import { z } from "zod";
import type { ResolvedOmpRuntimeResources } from "../omp/runtime-resolver";
import { desktopSystemPermissionsSchema, type DesktopSystemPermissions } from "../../shared/computer-use";

const execFileAsync = promisify(execFile);
const helperResultSchema = z
  .object({ status: z.enum(["requestSent", "alreadyGranted"]) })
  .strict();
const HELPER_PATH = "scripts/omp-desktop-permission-helper.mjs";

async function permissionHelper(
  runtime: ResolvedOmpRuntimeResources,
  permission: "screenCapture" | "accessibility" | "check",
  signal?: AbortSignal,
): Promise<unknown> {
  if (process.platform !== "darwin")
    throw new Error("系统权限请求目前仅支持 macOS。");

  const root = await realpath(runtime.runtimeDirectory).catch(() => null);
  const helper = join(runtime.runtimeDirectory, HELPER_PATH);
  const helperRealPath = await realpath(helper).catch(() => null);
  if (!root || !helperRealPath || !isAbsolute(helperRealPath))
    throw new Error("系统权限请求暂不可用。");
  const relativePath = relative(root, helperRealPath);
  if (
    relativePath === ".." ||
    relativePath.startsWith(`..${sep}`) ||
    isAbsolute(relativePath)
  )
    throw new Error("系统权限请求暂不可用。");
  const info = await lstat(helper).catch(() => null);
  if (!info?.isFile() || info.isSymbolicLink())
    throw new Error("系统权限请求暂不可用。");

  try {
    const { stdout } = await execFileAsync(
      runtime.bunPath,
      ["--no-env-file", helperRealPath, permission],
      {
        timeout: permission === "check" ? 10_000 : 300_000,
        signal,
        cwd: root,
        maxBuffer: 2_048,
        encoding: "utf8",
        windowsHide: true,
        env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "en_US.UTF-8" },
      },
    );
    return JSON.parse(stdout.trim());
  } catch {
    throw new Error("macOS 系统权限请求未能发出；可以改为前往系统设置手动开启。");
  }
}

export async function requestDesktopPermission(
  runtime: ResolvedOmpRuntimeResources,
  permission: "screenCapture" | "accessibility",
  signal?: AbortSignal,
): Promise<"requestSent" | "alreadyGranted"> {
  return helperResultSchema.parse(await permissionHelper(runtime, permission, signal)).status;
}

export async function checkDesktopPermissions(
  runtime: ResolvedOmpRuntimeResources,
  signal?: AbortSignal,
): Promise<DesktopSystemPermissions> {
  return desktopSystemPermissionsSchema.parse(await permissionHelper(runtime, "check", signal));
}
