import { relative } from "node:path";
import { resolvePathAlias } from "../../infrastructure/review-fs.js";

export function isPrivateDataDirectory(
  userDataRoot: string,
  cwd: string,
): boolean {
  const path = relative(
    resolvePathAlias(userDataRoot),
    resolvePathAlias(cwd),
  ).replaceAll("\\", "/");
  // userData/workspace is main's PUBLIC Recent work folder. Host state and
  // OMP config/session directories remain technical application data.
  if (path === "host/projects" || path.startsWith("host/projects/"))
    return false; // Existing new-runtime project records retain their owned folders.
  return (
    path === "" ||
    path === "host" ||
    path.startsWith("host/") ||
    path === "runtime" ||
    path.startsWith("runtime/") ||
    path === "omp-runtime" ||
    path.startsWith("omp-runtime/")
  );
}
