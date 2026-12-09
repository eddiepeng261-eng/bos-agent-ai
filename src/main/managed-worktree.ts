import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, realpath, rm, stat, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { z } from "zod";
import { renameReplacingFile } from "../infrastructure/atomic-file.js";
import { gitExec, gitPorcelainEntries, gitShowHeadBytes } from "../infrastructure/git-exec.js";
import { resolveUnderCwd } from "../infrastructure/review-fs.js";
import { SerialQueue } from "../shared/serial-queue.js";
import type { HostDiagnosticsAdapter } from "./diagnostics/host-adapter.js";
import { diagnosticsSessionReference } from "./diagnostics/omp-adapter.js";
import type { DiagnosticsScope } from "../shared/diagnostics.js";

const FILE_LIMIT = 4 * 1024 * 1024;
const FILE_COUNT_LIMIT = 1000;
const sessionIdSchema = z.string().uuid();
const sourceMutations = new Map<string, SerialQueue>();
type FileState = { bytes: Buffer | null; mode: number };

export interface ManagedOmpWorktree {
  sessionId: string;
  sourceCwd: string;
  executionCwd: string;
  path: string;
  branch: string;
  baseCommit: string;
}

function sameBytes(left: Buffer | null, right: Buffer | null): boolean {
  return left === null ? right === null : right !== null && left.equals(right);
}

function sameFile(left: FileState, right: FileState): boolean {
  return sameBytes(left.bytes, right.bytes) && (left.bytes === null || Boolean(left.mode & 0o111) === Boolean(right.mode & 0o111));
}

async function readRegularFile(path: string): Promise<FileState> {
  const info = await lstat(path).catch(error => { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; });
  if (!info) return { bytes: null, mode: 0 };
  if (!info.isFile()) throw new Error("工作树包含不受支持的路径或符号链接");
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const file = await handle.stat();
    if (!file.isFile() || file.size > FILE_LIMIT) throw new Error("工作树文件无效或超过 4MB 的安全应用上限");
    const bytes = await handle.readFile();
    if (bytes.length > FILE_LIMIT) throw new Error("工作树文件超过 4MB 的安全应用上限");
    return { bytes, mode: file.mode & 0o777 };
  } finally { await handle.close(); }
}

/** Host-owned Git checkout operations. No Renderer path or Git command reaches this service. */
export class ManagedOmpWorktreeService {
  constructor(private readonly root: string, private readonly hostDiagnostics?: HostDiagnosticsAdapter) {
    if (!isAbsolute(root)) throw new Error("worktree host root must be absolute");
  }
  async create(sessionId: string, selectedCwd: string): Promise<ManagedOmpWorktree> {
    sessionIdSchema.parse(sessionId);
    const opId = randomUUID();
    const scope: DiagnosticsScope = { sessionId: diagnosticsSessionReference(sessionId), hostOperationId: opId };
    try {
      const sourceCwd = await realpath(selectedCwd);
      if (!(await stat(sourceCwd)).isDirectory()) throw new Error("工作区必须是目录");
      const repo = await this.repoRoot(sourceCwd);
      const suffix = relative(repo, sourceCwd);
      if (suffix === ".." || suffix.startsWith(`..${sep}`)) throw new Error("工作区不在 Git 仓库中");
      const base = await gitExec(repo, ["rev-parse", "--verify", "HEAD"]);
      if (base.code !== 0 || !/^[0-9a-f]{40}$/.test(base.stdout.trim())) throw new Error("工作区需要已有 Git 提交");
      if (suffix) {
        const type = await gitExec(repo, ["cat-file", "-t", `${base.stdout.trim()}:${suffix.split(sep).join("/")}`]);
        if (type.code !== 0 || type.stdout.trim() !== "tree") throw new Error("所选工作区目录尚未进入 Git 提交，不能创建隔离检出");
      }
      const branch = `bosagent/${sessionId.replaceAll("-", "").slice(0, 12)}`;
      const existingBranch = await gitExec(repo, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]);
      if (existingBranch.code === 0) throw new Error("隔离分支已存在，未覆盖");
      await mkdir(this.root, { recursive: true, mode: 0o700 });
      const path = join(this.root, sessionId);
      try { await lstat(path); throw new Error("隔离检出路径已存在，未覆盖"); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      const added = await gitExec(repo, ["worktree", "add", "-b", branch, path, base.stdout.trim()]);
      if (added.code !== 0) throw new Error("无法创建 Git 隔离检出；已有目录或分支不会自动清理");
      const executionCwd = suffix ? join(path, suffix) : path;
      const exists = await stat(executionCwd).catch(() => null);
      if (!exists?.isDirectory()) {
        const removed = await gitExec(repo, ["worktree", "remove", path]);
        if (removed.code === 0) await gitExec(repo, ["branch", "-d", branch]);
        throw new Error("隔离检出缺少所选工作区目录；未强制删除任何改动");
      }
      this.hostDiagnostics?.recordWorktree(scope, { worktreeOperationId: opId, phase: "checkout", outcome: "succeeded" });
      return { sessionId, sourceCwd, executionCwd, path, branch, baseCommit: base.stdout.trim() };
    } catch (err) {
      this.hostDiagnostics?.recordWorktree(scope, { worktreeOperationId: opId, phase: "checkout", outcome: "failed", reasonCode: "add_failed" });
      throw err;
    }
  }

  async apply(record: ManagedOmpWorktree): Promise<{ applied: number }> {
    return this.mutateSource(record, () => this.applyLocked(record));
  }

  private async applyLocked(record: ManagedOmpWorktree): Promise<{ applied: number }> {
    const opId = randomUUID();
    const scope: DiagnosticsScope = { sessionId: diagnosticsSessionReference(record.sessionId), hostOperationId: opId };
    let applied = 0;
    try {
      await this.verify(record);
      const currentHead = await gitExec(record.path, ["rev-parse", "HEAD"]);
      if (currentHead.code !== 0 || currentHead.stdout.trim() !== record.baseCommit) throw new Error("隔离分支包含提交；当前只支持应用未提交改动");
      const entries = await gitPorcelainEntries(record.executionCwd);
      if (entries.length > FILE_COUNT_LIMIT) throw new Error("隔离检出改动超过 1000 个文件的应用上限");
      const planned: Array<{ relativePath: string; ours: FileState; theirs: FileState }> = [];
      for (const entry of entries) {
        if (entry.status === "conflict") throw new Error("隔离检出存在未解决的冲突");
        const from = resolveUnderCwd(record.executionCwd, entry.path);
        const to = resolveUnderCwd(record.sourceCwd, entry.path);
        if (!from || !to) throw new Error(`工作树路径无效或包含符号链接：${entry.path}`);
        const sourcePath = entry.sourcePath ?? entry.path;
        const baseBytes = await gitShowHeadBytes(record.path, sourcePath);
        const tree = baseBytes === null ? null : await gitExec(record.path, ["ls-tree", "-z", "HEAD", "--", `:(literal)${sourcePath}`]);
        if (tree && (tree.code !== 0 || !/^(100644|100755) blob [0-9a-f]{40}\t/.test(tree.stdout))) throw new Error("Git 文件模式不受支持；已保留检出");
        const base: FileState = { bytes: baseBytes, mode: tree?.stdout.startsWith("100755") ? 0o755 : 0o644 };
        const ours = await readRegularFile(to);
        const theirs = entry.status === "deleted" ? { bytes: null, mode: 0 } : await readRegularFile(from);
        if (sameFile(ours, theirs)) continue;
        if (!sameFile(ours, base)) throw new Error(`项目目录里已有不同改动，未应用：${entry.path}`);
        planned.push({ relativePath: entry.path, ours, theirs });
      }
      for (const item of planned) {
        const to = resolveUnderCwd(record.sourceCwd, item.relativePath);
        if (!to || !sameFile(await readRegularFile(to), item.ours)) throw new Error("项目目录在应用期间发生变化，已停止");
        if (item.theirs.bytes === null) await unlink(to).catch(error => { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; });
        else {
          await mkdir(dirname(to), { recursive: true });
          if (resolveUnderCwd(record.sourceCwd, item.relativePath) !== to) throw new Error("项目路径在应用期间发生变化，已停止");
          const temporary = join(dirname(to), `.bosagent-${randomUUID()}.tmp`);
          try {
            const handle = await open(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
            try {
              await handle.writeFile(item.theirs.bytes);
              const mode = item.ours.bytes === null ? item.theirs.mode : (item.ours.mode & ~0o111) | (item.theirs.mode & 0o111);
              await handle.chmod(mode);
            } finally { await handle.close(); }
            if (resolveUnderCwd(record.sourceCwd, item.relativePath) !== to || !sameFile(await readRegularFile(to), item.ours)) throw new Error("项目目录在应用期间发生变化，已停止");
            await renameReplacingFile(temporary, to);
          } finally { await rm(temporary, { force: true }).catch(() => undefined); }
        }
        applied++;
      }
      this.hostDiagnostics?.recordWorktree(scope, { worktreeOperationId: opId, phase: "apply", filesCount: applied, outcome: "succeeded" });
      return { applied };
    } catch (err) {
      this.hostDiagnostics?.recordWorktree(scope, { worktreeOperationId: opId, phase: "apply", filesCount: applied, outcome: applied > 0 ? "partial" : "failed", reasonCode: applied > 0 ? "concurrent_modification" : "conflict" });
      throw err;
    }
  }
  async removeClean(record: ManagedOmpWorktree): Promise<void> {
    const opId = randomUUID();
    const scope: DiagnosticsScope = { sessionId: diagnosticsSessionReference(record.sessionId), hostOperationId: opId };
    try {
      await this.verify(record);
      const entries = await gitPorcelainEntries(record.path);
      if (entries.length) throw new Error("隔离检出尚有改动；不能自动删除");
      const currentHead = await gitExec(record.path, ["rev-parse", "HEAD"]);
      if (currentHead.code !== 0 || currentHead.stdout.trim() !== record.baseCommit) throw new Error("隔离分支包含提交；不能自动删除");
      const removed = await gitExec(record.sourceCwd, ["worktree", "remove", record.path]);
      if (removed.code !== 0) throw new Error("无法移除干净的隔离检出");
      const retained = await this.removeOwnedBranch(record, record.baseCommit, false);
      if (retained) {
        this.hostDiagnostics?.recordWorktree(scope, { worktreeOperationId: opId, phase: "checkout_removed", retainedBranch: true, outcome: "partial", reasonCode: "branch_retained" });
        throw new Error("检出已移除，但隔离分支被保留以防数据丢失");
      }
      this.hostDiagnostics?.recordWorktree(scope, { worktreeOperationId: opId, phase: "checkout_removed", retainedBranch: false, outcome: "succeeded" });
    } catch (err) {
      this.hostDiagnostics?.recordWorktree(scope, { worktreeOperationId: opId, phase: "checkout_removed", outcome: "failed", reasonCode: "conflict" });
      throw err;
    }
  }
  async assertApplied(record: ManagedOmpWorktree): Promise<void> {
    await this.verify(record);
    const head = await gitExec(record.path, ["rev-parse", "HEAD"]);
    if (head.code !== 0 || head.stdout.trim() !== record.baseCommit) throw new Error("隔离分支包含提交；已保留检出");
    const ignored = await gitExec(record.path, ["ls-files", "--others", "--ignored", "--exclude-standard", "-z"]);
    if (ignored.code !== 0 || ignored.stdout) throw new Error("隔离检出包含忽略文件；已保留检出");
    const sourceRoot = await this.repoRoot(record.sourceCwd);
    const entries = await gitPorcelainEntries(record.path);
    if (entries.length > FILE_COUNT_LIMIT) throw new Error("隔离检出改动超过清理上限；已保留检出");
    for (const entry of entries) {
      const from = resolveUnderCwd(record.path, entry.path);
      const to = resolveUnderCwd(sourceRoot, entry.path);
      if (entry.status === "conflict" || !from || !to ||
        !sameFile(await readRegularFile(from), await readRegularFile(to))) {
        throw new Error("隔离检出还有未应用或不同的改动；已保留检出");
      }
    }
  }

  /** Only a stopped native writer may reach this cleanup path. */
  async removeApplied(record: ManagedOmpWorktree): Promise<boolean> {
    return this.mutateSource(record, () => this.removeAppliedLocked(record));
  }

  /** Explicit discard only: the host must relocate history and stop the writer first. */
  async prepareDiscard(record: ManagedOmpWorktree): Promise<string> {
    await this.verify(record);
    const head = await gitExec(record.path, ["rev-parse", "--verify", "HEAD"]);
    return z.string().regex(/^[0-9a-f]{40}$/).parse(head.code === 0 ? head.stdout.trim() : "");
  }

  async discard(record: ManagedOmpWorktree, expectedCommit?: string): Promise<boolean> {
    return this.mutateSource(record, async () => {
      this.verifyIdentity(record);
      if (expectedCommit) z.string().regex(/^[0-9a-f]{40}$/).parse(expectedCommit);
      const present = await lstat(record.path).catch(error => {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      });
      if (present) {
        const head = await this.prepareDiscard(record);
        if (expectedCommit && head !== expectedCommit) throw new Error("隔离分支在丢弃期间发生变化；已保留检出");
        expectedCommit ??= head;
        const removed = await gitExec(record.sourceCwd, ["worktree", "remove", "--force", record.path]);
        if (removed.code !== 0) throw new Error("无法丢弃隔离检出；已保留目录和会话记录");
      }
      const branch = await gitExec(record.sourceCwd, ["show-ref", "--verify", "--quiet", `refs/heads/${record.branch}`]);
      if (branch.code === 1) return false;
      const head = await gitExec(record.sourceCwd, ["rev-parse", "--verify", `refs/heads/${record.branch}`]);
      if (branch.code !== 0 || head.code !== 0) throw new Error("无法核对丢弃的隔离分支；已保留分支");
      // Match main's explicit discard, including committed changes. A durable
      // expected ref protects a branch reused after checkout removal/crash.
      if (head.stdout.trim() !== (expectedCommit ?? record.baseCommit)) return true;
      return this.removeOwnedBranch(record, expectedCommit ?? record.baseCommit, true);
    });
  }

  private async removeAppliedLocked(record: ManagedOmpWorktree): Promise<boolean> {
    await this.assertApplied(record);
    const removed = await gitExec(record.sourceCwd, ["worktree", "remove", "--force", record.path]);
    if (removed.code !== 0) throw new Error("无法清理已应用的隔离检出");
    return this.finishRemovalLocked(record);
  }

  /** Recover a removal interrupted after Git removed the owned checkout. */
  async finishRemoval(record: ManagedOmpWorktree): Promise<boolean> {
    return this.mutateSource(record, () => this.finishRemovalLocked(record));
  }

  private async finishRemovalLocked(record: ManagedOmpWorktree): Promise<boolean> {
    this.verifyIdentity(record);
    let present = true;
    try { await lstat(record.path); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; present = false; }
    if (present) return this.removeAppliedLocked(record);
    const branch = await gitExec(record.sourceCwd, ["show-ref", "--verify", "--quiet", `refs/heads/${record.branch}`]);
    if (branch.code === 1) return false;
    const head = await gitExec(record.sourceCwd, ["rev-parse", "--verify", `refs/heads/${record.branch}`]);
    if (branch.code !== 0 || head.code !== 0) throw new Error("无法核对隔离分支；已保留分支");
    if (head.stdout.trim() !== record.baseCommit) return true;
    // A changed source HEAD or another checkout may make -d refuse. The owned
    // ref preserves those commits; this optional cleanup must not block a
    // journal already returned to its authorized source folder.
    return this.removeOwnedBranch(record, record.baseCommit, false);
  }

  private async removeOwnedBranch(record: ManagedOmpWorktree, expectedCommit: string, force: boolean): Promise<boolean> {
    const worktrees = await gitExec(record.sourceCwd, ["worktree", "list", "--porcelain", "-z"]);
    if (worktrees.code !== 0 || worktrees.stdout.split("\0").includes(`branch refs/heads/${record.branch}`)) return true;
    if (!force && (await gitExec(record.sourceCwd, ["merge-base", "--is-ancestor", expectedCommit, "HEAD"])).code !== 0) return true;
    // Compare and delete under Git's ref lock. A separate read followed by
    // branch -D/-d could delete a ref moved by another Git client in between.
    return (await gitExec(record.sourceCwd, ["update-ref", "-d", `refs/heads/${record.branch}`, expectedCommit])).code !== 0;
  }

  async executionDirectory(record: ManagedOmpWorktree): Promise<string> {
    await this.verify(record);
    return record.executionCwd;
  }

  private async mutateSource<T>(record: ManagedOmpWorktree, operation: () => Promise<T>): Promise<T> {
    const source = await this.repoRoot(record.sourceCwd);
    let queue = sourceMutations.get(source);
    if (!queue) { queue = new SerialQueue(); sourceMutations.set(source, queue); }
    return queue.run(operation);
  }

  private async repoRoot(cwd: string): Promise<string> {
    const root = await gitExec(cwd, ["rev-parse", "--show-toplevel"]);
    if (root.code !== 0 || !root.stdout.trim()) throw new Error("当前工作区不是 Git 仓库");
    return realpath(root.stdout.trim());
  }

  private async verify(record: ManagedOmpWorktree): Promise<void> {
    this.verifyIdentity(record);
    const pathInfo = await lstat(record.path);
    if (!pathInfo.isDirectory() || pathInfo.isSymbolicLink()) throw new Error("隔离检出路径无效");
    const canonicalPath = await realpath(record.path);
    const checkoutRoot = await this.repoRoot(record.executionCwd);
    if (checkoutRoot !== canonicalPath) throw new Error("隔离检出不属于当前会话");
    const sourceGit = await gitExec(record.sourceCwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    const worktreeGit = await gitExec(record.path, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    if (sourceGit.code !== 0 || worktreeGit.code !== 0 ||
      (await realpath(sourceGit.stdout.trim())) !== (await realpath(worktreeGit.stdout.trim()))) {
      throw new Error("隔离检出与来源仓库的 Git 归属不一致");
    }
    const expectedSuffix = relative(await this.repoRoot(record.sourceCwd), record.sourceCwd);
    if (record.executionCwd !== (expectedSuffix ? join(record.path, expectedSuffix) : record.path)) throw new Error("隔离执行目录已改变");
    const branch = await gitExec(record.path, ["symbolic-ref", "--short", "HEAD"]);
    if (branch.code !== 0 || branch.stdout.trim() !== record.branch) throw new Error("隔离分支已改变");
  }

  private verifyIdentity(record: ManagedOmpWorktree): void {
    sessionIdSchema.parse(record.sessionId);
    if (record.path !== join(this.root, record.sessionId) || !/^[0-9a-f]{40}$/.test(record.baseCommit) ||
      record.branch !== `bosagent/${record.sessionId.replaceAll("-", "").slice(0, 12)}`) throw new Error("隔离检出记录无效");
  }
}
