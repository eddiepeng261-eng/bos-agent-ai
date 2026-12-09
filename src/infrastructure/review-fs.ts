// Host utility selectively migrated from main_bk.
import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, resolve, sep, win32 } from "node:path";
import { isDeniedReviewPath } from "../shared/review.js";

export function resolveUnderCwd(
  cwd: string,
  relativePath: string,
): string | null {
  // Git -z paths use '/' on every platform. A backslash is a literal filename
  // character on POSIX, while Windows treats it as a separator.
  if (!relativePath || relativePath.includes("\0") || relativePath.startsWith("file:") || isAbsolute(relativePath) || win32.isAbsolute(relativePath)) return null;
  const relative = process.platform === "win32" ? relativePath.replaceAll("\\", "/") : relativePath;
  const parts = relative.split("/");
  if (parts.some(part => !part || part === "." || part === "..")) return null;
  if (isDeniedReviewPath(relative)) return null;
  const root = resolve(cwd);
  const absolute = resolve(cwd, ...parts);
  if (absolute !== root && !absolute.startsWith(root + sep)) return null;
  let current = root;
  for (const part of parts) {
    current = resolve(current, part);
    try {
      if (lstatSync(current).isSymbolicLink()) return null;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      // A file used as an intermediate directory makes the reference invalid,
      // just like a missing path. Keep propagating permission and I/O failures.
      if (code === "ENOTDIR") return null;
      if (code !== "ENOENT") throw error;
    }
  }
  return absolute;
}

export function resolvePathAlias(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}
