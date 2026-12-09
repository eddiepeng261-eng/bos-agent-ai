// Host utility selectively migrated from main_bk.
import { open } from "node:fs/promises";
import { constants } from "node:fs";
import {
  CHECKPOINT_FILE_LIMIT,
  isDeniedReviewPath,
  type GitStatus,
  type ReviewFile,
  type ReviewSkip,
  type WorkspaceDiff,
} from "../shared/review.js";
import { editedFilePatch, filePatchFromContents } from "../shared/tool-patch.js";
import { resolveUnderCwd } from "../infrastructure/review-fs.js";
import { GitUnavailableError, gitExec, gitPorcelainEntries } from "../infrastructure/git-exec.js";
import { parseGitPorcelain } from "../shared/git-porcelain.js";

export { parseGitPorcelain };
export type { GitPorcelainEntry } from "../shared/git-porcelain.js";

const GIT_MAX_FILES = 50;

async function readTextFile(
  absolute: string,
): Promise<{ text: string; tooLarge: boolean } | null> {
  try {
    const handle = await open(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const fileStat = await handle.stat();
      if (!fileStat.isFile()) return null;
      if (fileStat.size > CHECKPOINT_FILE_LIMIT) return { text: "", tooLarge: true };
      const buffer = Buffer.alloc(CHECKPOINT_FILE_LIMIT + 1);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null);
        if (!bytesRead) break;
        length += bytesRead;
      }
      const contents = buffer.subarray(0, length);
      if (length > CHECKPOINT_FILE_LIMIT || contents.includes(0)) return { text: "", tooLarge: true };
      return { text: contents.toString("utf8"), tooLarge: false };
    } finally { await handle.close(); }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

type GitWorkspaceState = "available" | "none" | "unavailable";

async function gitWorkspaceState(cwd: string): Promise<GitWorkspaceState> {
  let inside: Awaited<ReturnType<typeof gitExec>>;
  try {
    inside = await gitExec(cwd, ["rev-parse", "--is-inside-work-tree"]);
  } catch (error) {
    if (error instanceof GitUnavailableError) return "unavailable";
    throw error;
  }
  if (inside.code === 0) return inside.stdout.trim() === "true" ? "available" : "none";
  // Only Git's explicit non-repository result is a successful empty review.
  // Corrupt metadata, unsafe ownership, permissions and process failures are errors.
  if (/^fatal: not a git repository\b/m.test(inside.stderr)) return "none";
  throw new Error("无法读取 Git 工作区身份。");
}

export async function readGitStatus(cwd: string): Promise<GitStatus> {
  const state = await gitWorkspaceState(cwd);
  if (state === "none") return { kind: "none" };
  if (state === "unavailable") return { kind: "unavailable", reason: "git-not-installed" };
  const branch = await gitExec(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const status = await gitExec(cwd, ["status", "--porcelain=v1", "-z", "-uall", "--", "."]);
  if (status.code !== 0) throw new Error("无法读取 Git 工作区状态。");
  return {
    kind: "git",
    branch: branch.stdout.trim() || "HEAD",
    dirty: status.stdout.trim().length > 0,
  };
}

export async function readWorkspaceDiff(cwd: string): Promise<WorkspaceDiff> {
  const empty = (): WorkspaceDiff => ({
    kind: "none",
    branch: null,
    files: [],
    skipped: [],
    additions: 0,
    deletions: 0,
  });
  if ((await gitWorkspaceState(cwd)) !== "available") return empty();
  const branch = await gitExec(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const allEntries = await gitPorcelainEntries(cwd);
  const entries = allEntries.slice(0, GIT_MAX_FILES);
  const skipped: ReviewSkip[] = allEntries.slice(GIT_MAX_FILES).map(entry => ({ path: entry.path, reason: "超过 50 个文件的预览上限" }));
  const files: ReviewFile[] = [];
  let additions = 0;
  let deletions = 0;
  for (const entry of entries) {
    if (isDeniedReviewPath(entry.path)) {
      skipped.push({ path: entry.path, reason: "敏感路径未展示" });
      continue;
    }
    const absolute = resolveUnderCwd(cwd, entry.path);
    if (!absolute) {
      skipped.push({ path: entry.path, reason: "路径无效" });
      continue;
    }
    let patch = undefined;
    let tooLarge = false;
    if (entry.status === "untracked" || entry.status === "added") {
      const current = await readTextFile(absolute);
      if (current?.tooLarge) tooLarge = true;
      else if (current)
        patch = filePatchFromContents(entry.path, "write", "", current.text);
    } else if (entry.status === "deleted") {
      const show = await gitExec(cwd, ["show", `HEAD:${entry.sourcePath ?? entry.path}`]);
      if (Buffer.byteLength(show.stdout) > CHECKPOINT_FILE_LIMIT || show.stdout.includes("\0")) tooLarge = true;
      else if (show.code === 0)
        patch = filePatchFromContents(entry.path, "delete", show.stdout, "");
    } else {
      const current = await readTextFile(absolute);
      const head = await gitExec(cwd, ["show", `HEAD:${entry.sourcePath ?? entry.path}`]);
      const oldText = head.code === 0 ? head.stdout : "";
      if (current?.tooLarge || Buffer.byteLength(oldText) > CHECKPOINT_FILE_LIMIT || oldText.includes("\0")) tooLarge = true;
      else
        patch = editedFilePatch(entry.path, oldText, current?.text ?? "");
    }
    if (patch) {
      additions += patch.additions;
      deletions += patch.deletions;
    }
    files.push({
      path: entry.path,
      status: entry.status,
      ...(patch ? { patch } : {}),
      ...(tooLarge ? { tooLarge: true } : {}),
    });
  }
  return {
    kind: "workspace",
    branch: branch.stdout.trim() || "HEAD",
    files,
    skipped,
    additions,
    deletions,
  };
}
