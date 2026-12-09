import { constants } from "node:fs";
import { lstat, realpath, open } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { isDeniedReviewPath } from "../../shared/review.js";

export class FileOperationError extends Error {
  constructor(
    readonly code:
      | "denied"
      | "conflict"
      | "missing"
      | "exists"
      | "limit"
      | "invalid",
    message: string,
  ) {
    super(message);
  }
}
export function validateRelative(path: string, allowRoot = false): void {
  if (allowRoot && path === "") return;
  if (
    !path ||
    isAbsolute(path) ||
    path.includes("\\") ||
    path.includes(":") ||
    path.split("/").some((p) => !p || p === "." || p === "..") ||
    isDeniedReviewPath(path)
  )
    throw new FileOperationError("denied", "fileWorkbench.errors.invalidPath");
}
/** Refuse links in every component, including links that resolve inside the root. */
export async function checkedPath(
  root: string,
  path: string,
  allowMissing = false,
): Promise<string> {
  validateRelative(path, true);
  let current = root;
  const parts = path ? path.split("/") : [];
  for (let index = 0; index < parts.length; index++) {
    current = join(current, parts[index]);
    const info = await lstat(current).catch((error) => {
      if (allowMissing && index === parts.length - 1 && error.code === "ENOENT")
        return null;
      throw error;
    });
    if (info?.isSymbolicLink())
      throw new FileOperationError(
        "denied",
        "fileWorkbench.errors.symlinkDenied",
      );
    if (info && index < parts.length - 1 && !info.isDirectory())
      throw new FileOperationError(
        "invalid",
        "fileWorkbench.errors.parentNotDirectory",
      );
  }
  const canonical = await realpath(
    allowMissing ? join(current, "..") : current,
  );
  const rel = relative(root, canonical);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))
    throw new FileOperationError(
      "denied",
      "fileWorkbench.errors.pathOutsideWorkspace",
    );
  return current;
}
export async function readBounded(
  root: string,
  path: string,
  limit: number,
): Promise<{ bytes: Buffer; mode: number; stamp: string }> {
  validateRelative(path);
  const absolute = await checkedPath(root, path);
  // O_NONBLOCK prevents a replaced FIFO from hanging Main before fstat.
  const handle = await open(
    absolute,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const info = await handle.stat();
    if (!info.isFile())
      throw new FileOperationError(
        "invalid",
        "fileWorkbench.errors.notRegularFile",
      );
    if (info.size > limit)
      throw new FileOperationError(
        "limit",
        "fileWorkbench.errors.fileSizeLimit",
      );
    const buffer = Buffer.alloc(info.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(
        buffer,
        length,
        buffer.length - length,
        length,
      );
      if (!bytesRead) break;
      length += bytesRead;
    }
    const after = await handle.stat();
    if (
      length !== info.size ||
      after.mtimeMs !== info.mtimeMs ||
      after.ctimeMs !== info.ctimeMs
    )
      throw new FileOperationError(
        "conflict",
        "fileWorkbench.errors.readConflict",
      );
    return {
      bytes: buffer.subarray(0, length),
      mode: info.mode,
      stamp: `${info.dev}:${info.ino}:${info.mtimeMs}:${info.ctimeMs}`,
    };
  } finally {
    await handle.close();
  }
}
