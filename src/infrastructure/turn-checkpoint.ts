import { createHash } from "node:crypto";
import {
  mkdirSync,
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  rmSync,
} from "node:fs";
import { mkdir, readFile, unlink, writeFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import {
  CHECKPOINT_FILE_LIMIT,
  CHECKPOINT_HISTORY_LIMIT,
  CHECKPOINT_PROMPT_LIMIT,
  CHECKPOINT_TOTAL_LIMIT,
  isDeniedReviewPath,
  type ReviewFile,
  type ReviewSkip,
  type RestoreTurnResult,
  type TurnDiff,
  type TurnHistoryRun,
} from "../shared/review";
import { editedFilePatch, filePatchFromContents } from "../shared/tool-patch";
import { writeAtomicFile } from "./atomic-file";
import { resolveUnderCwd } from "./review-fs";

const snapshotFileSchema = z.object({
  path: z.string().min(1).max(4096),
  existed: z.boolean(),
  tooLarge: z.boolean(),
  binary: z.boolean(),
  bytes: z.number().int().nonnegative(),
});

const manifestSchema = z.object({
  version: z.literal(1),
  sessionId: z.string().uuid(),
  runId: z.string().uuid(),
  cwd: z.string().min(1).max(4096),
  startedAt: z.number().optional(),
  firstPrompt: z.string().max(CHECKPOINT_PROMPT_LIMIT).optional(),
  files: z.array(snapshotFileSchema),
  totalBytes: z.number().int().nonnegative(),
  bashSkipped: z.boolean().optional(),
  skipped: z.array(z.object({ path: z.string().min(1).max(4096), reason: z.string().min(1).max(500) })).optional(),
});

export type CheckpointManifest = z.infer<typeof manifestSchema>;
type SnapshotFile = z.infer<typeof snapshotFileSchema>;

const currentSchema = z.object({
  runId: z.string().uuid(),
});

function blobName(relativePath: string): string {
  return createHash("sha256").update(relativePath).digest("hex");
}

function isBinary(buffer: Buffer): boolean {
  return buffer.includes(0);
}

export class TurnCheckpointStore {
  constructor(private readonly agentDir: string) {}

  sessionDir(sessionId: string): string {
    return join(this.agentDir, "checkpoints", sessionId);
  }

  runDir(sessionId: string, runId: string): string {
    return join(this.sessionDir(sessionId), runId);
  }

  async begin(
    sessionId: string,
    runId: string,
    cwd: string,
    prompt?: string,
  ): Promise<void> {
    const existing = this.readManifest(sessionId, runId);
    if (existing) return;
    const dir = this.runDir(sessionId, runId);
    mkdirSync(dir, { recursive: true });
    this.writeManifest({
      version: 1,
      sessionId,
      runId,
      cwd,
      startedAt: Date.now(),
      ...(prompt ? { firstPrompt: prompt.slice(0, CHECKPOINT_PROMPT_LIMIT) } : {}),
      files: [],
      totalBytes: 0,
      bashSkipped: false,
    });
    writeAtomicFile(
      join(this.sessionDir(sessionId), "current.json"),
      JSON.stringify({ runId }),
    );
  }

  currentRunId(sessionId: string): string | null {
    try {
      const parsed = currentSchema.safeParse(
        JSON.parse(
          readFileSync(join(this.sessionDir(sessionId), "current.json"), "utf8"),
        ),
      );
      return parsed.success ? parsed.data.runId : null;
    } catch {
      return null;
    }
  }

  /**
   * Enumerate preserved run manifests, newest first. Read-only: history is
   * never cleaned here, so the list shrinks only if runs are removed elsewhere.
   */
  listRuns(sessionId: string): TurnHistoryRun[] {
    try {
      const entries = readdirSync(this.sessionDir(sessionId), { withFileTypes: true });
      const runs: TurnHistoryRun[] = [];
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const manifest = this.readManifest(sessionId, entry.name);
        if (!manifest) continue;
        let updatedAt: number | null = null;
        try {
          updatedAt = statSync(
            join(this.runDir(sessionId, entry.name), "manifest.json"),
          ).mtimeMs;
        } catch {
          /* manifest stat is advisory only */
        }
        runs.push({
          runId: manifest.runId,
          fileCount: manifest.files.length,
          totalBytes: manifest.totalBytes,
          startedAt: manifest.startedAt ?? null,
          firstPrompt: manifest.firstPrompt ?? null,
          updatedAt,
        });
      }
      return runs
        .sort((a, b) => (b.startedAt ?? b.updatedAt ?? 0) - (a.startedAt ?? a.updatedAt ?? 0))
        .slice(0, CHECKPOINT_HISTORY_LIMIT);
    } catch {
      return [];
    }
  }

  async capture(
    sessionId: string,
    runId: string,
    cwd: string,
    relativePath: string,
  ): Promise<void> {
    if (isDeniedReviewPath(relativePath)) return;
    const absolute = resolveUnderCwd(cwd, relativePath);
    if (!absolute) return;
    let manifest = this.readManifest(sessionId, runId);
    if (!manifest) {
      await this.begin(sessionId, runId, cwd);
      manifest = this.readManifest(sessionId, runId);
    }
    if (!manifest) return;
    if (manifest.files.some((item) => item.path === relativePath)) return;
    const entry = await this.snapshotFile(absolute, relativePath, manifest);
    manifest.files.push(entry.record);
    manifest.totalBytes += entry.storedBytes;
    this.writeManifest(manifest);
  }

  markSkipped(sessionId: string, runId: string, path: string, reason: string): void {
    const manifest = this.readManifest(sessionId, runId);
    if (!manifest) return;
    const skipped = manifest.skipped ?? [];
    if (skipped.some(item => item.path === path)) return;
    manifest.skipped = [...skipped, { path, reason }];
    this.writeManifest(manifest);
  }

  async captureCreated(
    sessionId: string,
    runId: string,
    cwd: string,
    relativePath: string,
  ): Promise<void> {
    if (isDeniedReviewPath(relativePath)) return;
    if (!resolveUnderCwd(cwd, relativePath)) return;
    let manifest = this.readManifest(sessionId, runId);
    if (!manifest) {
      await this.begin(sessionId, runId, cwd);
      manifest = this.readManifest(sessionId, runId);
    }
    if (!manifest) return;
    if (manifest.files.some((item) => item.path === relativePath)) return;
    manifest.files.push({
      path: relativePath,
      existed: false,
      tooLarge: false,
      binary: false,
      bytes: 0,
    });
    this.writeManifest(manifest);
  }

  async captureFromText(
    sessionId: string,
    runId: string,
    cwd: string,
    relativePath: string,
    text: string,
  ): Promise<void> {
    if (isDeniedReviewPath(relativePath)) return;
    if (!resolveUnderCwd(cwd, relativePath)) return;
    let manifest = this.readManifest(sessionId, runId);
    if (!manifest) {
      await this.begin(sessionId, runId, cwd);
      manifest = this.readManifest(sessionId, runId);
    }
    if (!manifest) return;
    if (manifest.files.some((item) => item.path === relativePath)) return;
    const buffer = Buffer.from(text, "utf8");
    const tooLarge =
      buffer.length > CHECKPOINT_FILE_LIMIT ||
      manifest.totalBytes + buffer.length > CHECKPOINT_TOTAL_LIMIT;
    if (tooLarge) {
      manifest.files.push({
        path: relativePath,
        existed: true,
        tooLarge: true,
        binary: false,
        bytes: buffer.length,
      });
      this.writeManifest(manifest);
      return;
    }
    const dir = this.runDir(sessionId, runId);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, blobName(relativePath)), buffer);
    manifest.files.push({
      path: relativePath,
      existed: true,
      tooLarge: false,
      binary: false,
      bytes: buffer.length,
    });
    manifest.totalBytes += buffer.length;
    this.writeManifest(manifest);
  }

  markBashSkipped(sessionId: string, runId: string): void {
    const manifest = this.readManifest(sessionId, runId);
    if (!manifest) return;
    manifest.bashSkipped = true;
    this.writeManifest(manifest);
  }

  async diff(sessionId: string, runId: string | null, expectedCwd: string): Promise<TurnDiff> {
    const resolved = runId ?? this.currentRunId(sessionId);
    const empty: TurnDiff = {
      kind: "turn",
      runId: resolved,
      files: [],
      skipped: [],
      additions: 0,
      deletions: 0,
      bashUntouched: false,
    };
    if (!resolved) return empty;
    const manifest = this.readManifest(sessionId, resolved);
    if (!manifest) return empty;
    // A checkpoint belongs to its captured execution directory, not just a session.
    // Keep history intact, but never read a previous checkout after relocation.
    if (manifest.cwd !== expectedCwd) return { ...empty, runId: null };
    if (!(await stat(expectedCwd)).isDirectory()) throw new Error("Checkpoint workspace is unavailable");
    const files: ReviewFile[] = [];
    const skipped: ReviewSkip[] = [...this.skipReasons(manifest)];
    let additions = 0;
    let deletions = 0;
    for (const item of manifest.files) {
      if (item.tooLarge || item.binary) continue;
      const current = await this.readCurrent(manifest.cwd, item.path);
      const previous = item.existed
        ? this.readSnapshotText(sessionId, resolved, item.path)
        : "";
      if (current.missing && !item.existed) continue;
      if (!current.missing && current.text === previous) continue;
      const status = current.missing
        ? "deleted"
        : item.existed
          ? "modified"
          : "added";
      const kind =
        status === "deleted" ? "delete" : status === "added" ? "write" : "edit";
      const patch =
        kind === "edit"
          ? editedFilePatch(item.path, previous, current.text)
          : filePatchFromContents(
              item.path,
              kind,
              previous,
              current.missing ? "" : current.text,
            );
      if (patch) {
        additions += patch.additions;
        deletions += patch.deletions;
      }
      files.push({
        path: item.path,
        status,
        ...(patch ? { patch } : {}),
        ...(current.tooLarge ? { tooLarge: true } : {}),
      });
    }
    return {
      kind: "turn",
      runId: resolved,
      files,
      skipped,
      additions,
      deletions,
      bashUntouched: manifest.bashSkipped === true,
    };
  }

  async restore(
    sessionId: string,
    runId: string,
    expectedCwd: string,
    onlyPath?: string,
  ): Promise<RestoreTurnResult> {
    const resolved = runId;
    const manifest = this.readManifest(sessionId, resolved);
    if (!manifest) throw new Error("Checkpoint turn is unavailable");
    if (manifest.cwd !== expectedCwd)
      throw new Error("Checkpoint belongs to a different execution workspace");
    if (!(await stat(expectedCwd)).isDirectory()) throw new Error("Checkpoint workspace is unavailable");
    const restored: string[] = [];
    const skipped: ReviewSkip[] = [];
    for (const item of manifest.files) {
      if (onlyPath && item.path !== onlyPath) continue;
      if (item.tooLarge || item.binary) {
        skipped.push({
          path: item.path,
          reason: item.binary
            ? "二进制文件未纳入还原"
            : "超过 1MB，未纳入还原",
        });
        continue;
      }
      const absolute = resolveUnderCwd(manifest.cwd, item.path);
      if (!absolute) {
        skipped.push({ path: item.path, reason: "路径无效" });
        continue;
      }
      try {
        if (!item.existed) {
          await unlink(absolute).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT") throw error;
          });
        } else {
          const text = this.readSnapshotText(sessionId, resolved, item.path);
          await mkdir(dirname(absolute), { recursive: true });
          await writeFile(absolute, text, "utf8");
        }
        restored.push(item.path);
      } catch (error) {
        skipped.push({
          path: item.path,
          reason: error instanceof Error ? error.message : "还原失败",
        });
      }
    }
    return { restored, skipped };
  }

  async clearCurrent(sessionId: string): Promise<void> {
    await unlink(join(this.sessionDir(sessionId), "current.json")).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
  }

  removeSession(sessionId: string): void {
    const dir = this.sessionDir(sessionId);
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }

  private skipReasons(manifest: CheckpointManifest): ReviewSkip[] {
    return [...(manifest.skipped ?? []), ...manifest.files.flatMap((item) => {
      if (item.tooLarge)
        return [{ path: item.path, reason: "超过 1MB，未纳入还原" }];
      if (item.binary)
        return [{ path: item.path, reason: "二进制文件未纳入还原" }];
      return [];
    })];
  }

  private async snapshotFile(
    absolute: string,
    relativePath: string,
    manifest: CheckpointManifest,
  ): Promise<{ record: SnapshotFile; storedBytes: number }> {
    let fileStat: Awaited<ReturnType<typeof stat>>;
    try {
      fileStat = await stat(absolute);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        return {
          record: {
            path: relativePath,
            existed: false,
            tooLarge: false,
            binary: false,
            bytes: 0,
          },
          storedBytes: 0,
        };
      throw error;
    }
    if (!fileStat.isFile())
      return {
        record: {
          path: relativePath,
          existed: false,
          tooLarge: false,
          binary: false,
          bytes: 0,
        },
        storedBytes: 0,
      };
    const tooLarge =
      fileStat.size > CHECKPOINT_FILE_LIMIT ||
      manifest.totalBytes + fileStat.size > CHECKPOINT_TOTAL_LIMIT;
    if (tooLarge)
      return {
        record: {
          path: relativePath,
          existed: true,
          tooLarge: true,
          binary: false,
          bytes: fileStat.size,
        },
        storedBytes: 0,
      };
    const buffer = await readFile(absolute);
    if (isBinary(buffer))
      return {
        record: {
          path: relativePath,
          existed: true,
          tooLarge: false,
          binary: true,
          bytes: buffer.length,
        },
        storedBytes: 0,
      };
    const dir = this.runDir(manifest.sessionId, manifest.runId);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, blobName(relativePath)), buffer);
    return {
      record: {
        path: relativePath,
        existed: true,
        tooLarge: false,
        binary: false,
        bytes: buffer.length,
      },
      storedBytes: buffer.length,
    };
  }

  private async readCurrent(
    cwd: string,
    relativePath: string,
  ): Promise<{ missing: boolean; text: string; tooLarge: boolean }> {
    const absolute = resolveUnderCwd(cwd, relativePath);
    if (!absolute) return { missing: true, text: "", tooLarge: false };
    try {
      const fileStat = await stat(absolute);
      if (!fileStat.isFile())
        return { missing: true, text: "", tooLarge: false };
      if (fileStat.size > CHECKPOINT_FILE_LIMIT)
        return { missing: false, text: "", tooLarge: true };
      const buffer = await readFile(absolute);
      if (isBinary(buffer))
        return { missing: false, text: "", tooLarge: true };
      return { missing: false, text: buffer.toString("utf8"), tooLarge: false };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        return { missing: true, text: "", tooLarge: false };
      throw error;
    }
  }

  private readSnapshotText(
    sessionId: string,
    runId: string,
    relativePath: string,
  ): string {
    try {
      return readFileSync(
        join(this.runDir(sessionId, runId), blobName(relativePath)),
        "utf8",
      );
    } catch {
      return "";
    }
  }

  private readManifest(
    sessionId: string,
    runId: string,
  ): CheckpointManifest | null {
    try {
      const parsed = manifestSchema.safeParse(
        JSON.parse(
          readFileSync(join(this.runDir(sessionId, runId), "manifest.json"), "utf8"),
        ),
      );
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  private writeManifest(manifest: CheckpointManifest): void {
    writeAtomicFile(
      join(this.runDir(manifest.sessionId, manifest.runId), "manifest.json"),
      JSON.stringify(manifest),
    );
  }
}
