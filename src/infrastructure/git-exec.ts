// Host utility selectively migrated from main_bk.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { relative, resolve, sep } from "node:path";
import { realpath } from "node:fs/promises";
import { parseGitPorcelain, type GitPorcelainEntry } from "../shared/git-porcelain.js";

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 15_000;

export class GitUnavailableError extends Error {
  constructor() {
    super("Git is not installed or its macOS command line tools are unavailable.");
    this.name = "GitUnavailableError";
  }
}

function isMissingMacCommandLineTools(stderr: string): boolean {
  return /xcode-select: note: no developer tools were found|xcrun: error: invalid active developer path/i.test(stderr);
}

export async function gitExec(
  cwd: string,
  args: string[],
): Promise<{ stdout: string; stderr: string; code: number }> {
  try {
    const { stdout, stderr } = await execFileAsync("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", ...args], {
      cwd,
      encoding: "utf8",
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: 4 * 1024 * 1024,
    });
    return { stdout, stderr, code: 0 };
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & {
      stdout?: string;
      stderr?: string;
      code?: string | number;
    };
    if (failure.code === "ENOENT" || isMissingMacCommandLineTools(failure.stderr ?? ""))
      throw new GitUnavailableError();
    return {
      stdout: typeof failure.stdout === "string" ? failure.stdout : "",
      stderr: typeof failure.stderr === "string" ? failure.stderr : "",
      code: typeof failure.code === "number" ? failure.code : 1,
    };
  }
}

export async function isGitWorkTree(cwd: string): Promise<boolean> {
  try {
    const inside = await gitExec(cwd, ["rev-parse", "--is-inside-work-tree"]);
    return inside.code === 0 && inside.stdout.trim() === "true";
  } catch {
    return false;
  }
}

export async function gitPorcelainEntries(
  cwd: string,
): Promise<GitPorcelainEntry[]> {
  const [status, root] = await Promise.all([
    gitExec(cwd, ["status", "--porcelain=v1", "--no-renames", "-z", "-uall", "--", "."]),
    gitExec(cwd, ["rev-parse", "--show-toplevel"]),
  ]);
  if (status.code !== 0) throw new Error("无法读取 Git 工作区文件状态。");
  if (root.code !== 0) throw new Error("无法解析 Git 工作区根目录。");
  const selectedRoot = await realpath(cwd);
  return parseGitPorcelain(status.stdout).flatMap(entry => {
    const path = relative(selectedRoot, resolve(root.stdout.trim(), entry.path));
    if (!path || path === ".." || path.startsWith(`..${sep}`)) return [];
    return [{ ...entry, sourcePath: entry.path, path: path.split(sep).join("/") }];
  });
}

export async function gitShowHead(
  cwd: string,
  relativePath: string,
): Promise<string | null> {
  const show = await gitExec(cwd, ["show", `HEAD:${relativePath}`]);
  if (show.code !== 0) return null;
  return show.stdout;
}

export async function gitShowHeadBytes(
  cwd: string,
  relativePath: string,
): Promise<Buffer | null> {
  try {
    const { stdout } = await execFileAsync("git", ["show", `HEAD:${relativePath}`], {
      cwd,
      encoding: "buffer",
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: 4 * 1024 * 1024,
    });
    return Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout);
  } catch (error) {
    const failure = error as NodeJS.ErrnoException;
    if (failure.code === "ENOENT") throw new Error("未找到 git。");
    return null;
  }
}

export async function gitLsFiles(
  cwd: string,
  query = "",
): Promise<string[]> {
  const args = ["ls-files", "-co", "--exclude-standard"];
  if (query.trim()) args.push(`*${query}*`);
  const listed = await gitExec(cwd, args);
  if (listed.code !== 0) throw new Error("无法读取 Git 工作区文件列表。");
  return listed.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}
