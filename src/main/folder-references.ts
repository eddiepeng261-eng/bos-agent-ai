import { randomUUID } from "node:crypto";
import {
  readdir,
  realpath,
  rm,
  stat,
} from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import { readOptionalTextAsync, writeAtomicFileAsync } from "../infrastructure/atomic-file.js";
import {
  MAX_ATTACHMENTS,
  folderAttachmentSchema,
  type FolderAttachment,
} from "../shared/attachments.js";

/**
 * A folder reference is Main-owned metadata: the normalized directory path
 * stays in this private store and never enters SDK manifests or the renderer.
 * Records carry the account/PC scope so a later binding cannot inherit them.
 */
export const folderRecordSchema = z
  .object({
    version: z.literal(1),
    id: z.string().uuid(),
    name: folderAttachmentSchema.shape.name,
    path: z.string().min(1).max(4096),
    scope: z.string().min(1),
    /** Bound conversation; null while the reference is still a staged draft. */
    session: z.string().uuid().nullable(),
    createdAt: z.number(),
    updatedAt: z.number(),
  })
  .strict();
export type FolderRecord = z.infer<typeof folderRecordSchema>;
export type FolderAvailability =
  | "available"
  | "missing"
  | "permission_denied"
  | "unresolved";

const STAGED_FOLDER_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export class FolderReferenceStore {
  constructor(
    private readonly root: string,
    private readonly identity: () => string | null,
  ) {}

  private scope(): string {
    return this.identity() ?? "local";
  }

  private pathFor(id: string) {
    return join(this.root, `${id}.json`);
  }

  private async write(record: FolderRecord): Promise<void> {
    record.updatedAt = Date.now();
    await writeAtomicFileAsync(
      this.pathFor(record.id),
      JSON.stringify(folderRecordSchema.parse(record)),
      { flush: true },
    );
  }

  private async read(id: string): Promise<FolderRecord | null> {
    try {
      const raw = await readOptionalTextAsync(this.pathFor(id));
      if (raw === undefined) return null;
      const record = folderRecordSchema.parse(JSON.parse(raw));
      return record.id === id ? record : null;
    } catch {
      return null;
    }
  }

  private async records(): Promise<FolderRecord[]> {
    const entries = await readdir(this.root).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return [] as string[];
        throw error;
      },
    );
    const records: FolderRecord[] = [];
    for (const entry of entries) {
      if (!/^[0-9a-f-]{36}\.json$/i.test(entry)) continue;
      const record = await this.read(entry.slice(0, -5));
      if (record) records.push(record);
    }
    return records;
  }

  /**
   * Atomic mixed-batch admission for directories: resolve the real target of
   * each path first, then validate type and duplicates. Any failure discards
   * the whole batch so the existing draft stays untouched.
   */
  async stage(
    paths: string[],
    existingIds: string[],
    limit = MAX_ATTACHMENTS,
  ): Promise<FolderAttachment[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_ATTACHMENTS)
      throw new Error("文件夹数量限制无效。");
    // The caller already charged this whole batch against the remaining slots;
    // existingIds are only consulted for same-draft duplicate paths.
    if (paths.length > limit) throw new Error(`最多添加 ${MAX_ATTACHMENTS} 个条目。`);
    const scope = this.scope();
    const existing = await Promise.all(existingIds.map((id) => this.read(id)));
    const taken = new Set(
      existing
        .filter((record) => record && record.scope === scope)
        .map((record) => record!.path),
    );
    const created: FolderRecord[] = [];
    try {
      for (const selected of paths) {
        if (
          typeof selected !== "string" ||
          selected.length < 1 ||
          selected.length > 4096
        )
          throw new Error("文件夹路径无效。");
        // Resolve the link target once; the stored target never follows a
        // retargeted symlink later.
        const path = await realpath(selected);
        if (!isAbsolute(path)) throw new Error("文件夹路径无效。");
        const info = await stat(path);
        if (!info.isDirectory()) throw new Error("条目类型与文件夹引用不符。");
        if (taken.has(path)) throw new Error("同一个文件夹已添加。");
        taken.add(path);
        const record: FolderRecord = {
          version: 1,
          id: randomUUID(),
          name: path.split(/[\\/]/).at(-1) || "folder",
          path,
          scope,
          session: null,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        await this.write(record);
        created.push(record);
      }
      return created.map(({ id, name }) => ({
        id,
        kind: "folder" as const,
        name,
        access: "pc_local" as const,
      }));
    } catch (error) {
      await Promise.all(
        created.map((record) => rm(this.pathFor(record.id), { force: true })),
      );
      throw error;
    }
  }

  /** A reference may be bound exactly once; other sessions cannot reuse it. */
  async bind(sessionId: string, ids: string[]): Promise<FolderRecord[]> {
    z.string().uuid().parse(sessionId);
    if (!Array.isArray(ids) || ids.length > MAX_ATTACHMENTS || new Set(ids).size !== ids.length)
      throw new Error("文件夹引用列表无效。");
    const scope = this.scope();
    const records = await Promise.all(
      ids.map(async (id) => {
        if (!z.string().uuid().safeParse(id).success)
          throw new Error("文件夹引用列表无效。");
        const record = await this.read(id);
        if (!record || record.scope !== scope)
          throw new Error("文件夹引用不存在或已失效。");
        if (record.session && record.session !== sessionId)
          throw new Error("文件夹引用已属于其他会话。");
        return record;
      }),
    );
    for (const record of records)
      if (!record.session) await this.write({ ...record, session: sessionId });
    return records.map((record) => ({ ...record, session: sessionId }));
  }

  /** Main-only resolution for the local execution chain; paths stay private. */
  async resolve(sessionId: string, ids: string[]): Promise<FolderRecord[]> {
    const records = await this.bind(sessionId, ids);
    return records;
  }

  async availability(
    sessionId: string,
    id: string,
  ): Promise<FolderAvailability> {
    const record = await this.read(id).catch(() => null);
    if (
      !record ||
      record.session !== sessionId ||
      record.scope !== this.scope()
    )
      return "unresolved";
    try {
      const path = await realpath(record.path);
      // A retargeted root link must not silently redirect the reference.
      if (path !== record.path) return "unresolved";
      const info = await stat(path);
      return info.isDirectory() ? "available" : "missing";
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return "missing";
      if (code === "EACCES" || code === "EPERM") return "permission_denied";
      return "unresolved";
    }
  }

  /**
   * Cheap mapping check for history projection: only reads the private
   * records, never the user's directory, so a card can say "本地引用不可用"
   * without stat-per-frame or directory polling.
   */
  async missingMappings(sessionId: string, ids: string[]): Promise<string[]> {
    if (!ids.length) return [];
    const scope = this.scope();
    const missing: string[] = [];
    for (const id of ids) {
      const record = z.string().uuid().safeParse(id).success
        ? await this.read(id)
        : null;
      if (!record || record.session !== sessionId || record.scope !== scope)
        missing.push(id);
    }
    return missing;
  }

  /** Roll back staged references after a failed mixed batch; bound records stay. */
  async discard(ids: string[]): Promise<void> {
    for (const id of ids) {
      if (!z.string().uuid().safeParse(id).success) continue;
      const record = await this.read(id);
      if (record && !record.session)
        await rm(this.pathFor(record.id), { force: true });
    }
  }

  /** Session deletion removes only metadata; the user directory stays intact. */
  async discardSession(sessionId: string): Promise<void> {
    z.string().uuid().parse(sessionId);
    for (const record of await this.records())
      if (record.session === sessionId)
        await rm(this.pathFor(record.id), { force: true });
  }

  /** Unbound references expire like staged attachment metadata. */
  async pruneStaged(maxAgeMs = STAGED_FOLDER_MAX_AGE_MS): Promise<void> {
    const now = Date.now();
    for (const record of await this.records())
      if (!record.session && now - record.updatedAt > maxAgeMs)
        await rm(this.pathFor(record.id), { force: true });
  }
}
