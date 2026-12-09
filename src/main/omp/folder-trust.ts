import { randomUUID } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, parse, relative, sep } from "node:path";
import { homedir } from "node:os";
import type { FolderTrustResult, TrustedFolder } from "../../shared/folder-trust";
import type { DiagnosticsFields } from "../../shared/diagnostics";
import { diagnosticsReference } from "../diagnostics/omp-adapter";
export type { TrustedFolder } from "../../shared/folder-trust";

function contains(root: string, path: string): boolean {
  const child = relative(root, path);
  return child === "" || (!isAbsolute(child) && child !== ".." && !child.startsWith(`..${sep}`));
}
async function identity(path: string): Promise<TrustedFolder> {
  if (!isAbsolute(path)) throw new Error("Folder trust requires an absolute path");
  const canonical = await realpath(path);
  const info = await stat(canonical, { bigint: true });
  if (!info.isDirectory()) throw new Error("Folder is not a directory");
  return { path: canonical, dev: String(info.dev), ino: String(info.ino), birthtimeNs: String(info.birthtimeNs), policyVersion: 1 };
}
function same(a: TrustedFolder, b: TrustedFolder): boolean {
  return a.path === b.path && a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs;
}

type PendingFolder = {
  folder: TrustedFolder;
  expiresAt: number;
  revision: number;
  projectEdit: boolean;
  confirmed: boolean;
};

/** Main owns persisted trust; pending UI confirmations carry no authority. */
export class FolderTrust {
  private revision = 0;
  private readonly pending = new Map<string, PendingFolder>();
  constructor(private readonly storage: {
    read(): Promise<readonly TrustedFolder[]>;
    save(update: (records: TrustedFolder[]) => TrustedFolder[], forget?: readonly string[]): Promise<void>;
    allowed?: (path: string) => boolean;
    observe?: (fields: DiagnosticsFields["host.approval"]) => void;
    revoked?: (paths: readonly string[]) => Promise<void>;
  }) {}

  private observe(id: string, decision: DiagnosticsFields["host.approval"]["decision"], phase: DiagnosticsFields["host.approval"]["phase"], outcome: "succeeded" | "failed" = "succeeded"): void {
    try { this.storage.observe?.({ approvalId: diagnosticsReference("folder-trust", id), decision, phase, outcome }); }
    catch { /* Observability cannot change authorization. */ }
  }

  async isTrusted(path: string, snapshot?: readonly TrustedFolder[]): Promise<boolean> {
    const revision = this.revision;
    const records = snapshot ?? await this.storage.read();
    if (!records.length) return false;
    let target: TrustedFolder;
    try { target = await identity(path); } catch { return false; }
    if (this.storage.allowed?.(target.path) === false) return false;
    for (const record of records) {
      if (!contains(record.path, target.path)) continue;
      try { if (same(record, await identity(record.path))) return revision === this.revision; } catch { /* Removed or replaced. */ }
    }
    return false;
  }

  async prepare(path: string, projectEdit = false): Promise<FolderTrustResult> {
    const folder = await identity(path);
    if (folder.path === parse(folder.path).root || folder.path === homedir() || dirname(folder.path) === "/Volumes")
      throw new Error("请选择具体的项目文件夹，不要信任整个主目录或磁盘。");
    if (this.storage.allowed?.(folder.path) === false) throw new Error("此目录不能作为可信项目，请选择具体的项目文件夹。");
    if (await this.isTrusted(folder.path)) return { status: "trusted", path: folder.path };
    for (const [id, entry] of this.pending) if (entry.expiresAt < Date.now()) this.pending.delete(id);
    if (this.pending.size >= 64) throw new Error("请先完成已有的文件夹信任确认。");
    const id = randomUUID();
    this.pending.set(id, { folder, expiresAt: Date.now() + 5 * 60_000, revision: this.revision, projectEdit, confirmed: false });
    this.observe(id, "requested", "classified");
    return { status: "confirmation-required", id, path: folder.path };
  }

  async respond(id: string, allow: boolean): Promise<FolderTrustResult> {
    const pending = this.pending.get(id);
    this.pending.delete(id);
    if (!pending || pending.expiresAt < Date.now()) throw new Error("文件夹确认已失效，请重新选择文件夹。");
    if (!allow) { this.observe(id, "manual_rejected", "response_sent"); return { status: "cancelled" }; }
    try {
      if (!same(pending.folder, await identity(pending.folder.path))) throw new Error("文件夹已变化，请重新选择并确认。");
      if (this.storage.allowed?.(pending.folder.path) === false) throw new Error("此文件夹不能获得项目执行信任。");
      if (pending.projectEdit) {
        if (pending.confirmed || pending.revision !== this.revision) throw new Error("文件夹授权已变化，请重新确认。");
        this.pending.set(id, { ...pending, confirmed: true });
        return { status: "confirmed", id, path: pending.folder.path };
      }
      await this.storage.save(records => {
        if (pending.revision !== this.revision) throw new Error("文件夹授权已变化，请重新确认。");
        return [pending.folder, ...records.filter(record => record.path !== pending.folder.path)];
      });
      this.observe(id, "manual_approved", "grant_committed");
      return { status: "trusted", path: pending.folder.path };
    } catch (error) {
      this.observe(id, "manual_approved", "failed", "failed");
      throw error;
    }
  }

  /** The caller writes these grants and the project binding in one state update. */
  async projectGrants(
    required: readonly string[],
    ids: readonly string[],
    saved: TrustedFolder[],
  ): Promise<TrustedFolder[]> {
    const revision = this.revision;
    const grants = new Map<string, TrustedFolder>();
    for (const id of ids) {
      const entry = this.pending.get(id);
      if (!entry?.confirmed || entry.revision !== revision || entry.expiresAt < Date.now() ||
          !required.includes(entry.folder.path) || grants.has(entry.folder.path))
        throw new Error("文件夹信任确认已失效，请重新保存并确认。");
      const path = entry.folder.path;
      if (this.storage.allowed?.(path) === false ||
          !same(entry.folder, await identity(path)))
        throw new Error("文件夹已变化，请重新选择并确认。");
      grants.set(path, entry.folder);
    }
    for (const path of required) {
      if (!grants.has(path) && !await this.isTrusted(path, saved))
        throw new Error("请先确认新来源或新主文件夹的信任，再保存项目。");
    }
    if (revision !== this.revision || ids.some(id => !this.pending.has(id)))
      throw new Error("文件夹信任确认已变化，请重新保存并确认。");
    return grants.size ? [...grants.values(), ...saved.filter(folder => !grants.has(folder.path))] : saved;
  }

  projectGrantsCommitted(ids: readonly string[]): void {
    for (const id of ids) {
      this.pending.delete(id);
      this.observe(id, "manual_approved", "grant_committed");
    }
  }

  async revoke(path: string): Promise<void> {
    const retire = await this.commitRevocation([await realpath(path)]);
    await retire();
  }

  async commitRevocation(paths: readonly string[]): Promise<() => Promise<void>> {
    this.revision++;
    this.pending.clear();
    const id = randomUUID();
    let removed: string[] = [];
    await this.storage.save(records => {
      removed = records.filter(record => paths.some(target => contains(record.path, target) || contains(target, record.path))).map(record => record.path);
      return records.filter(record => !removed.includes(record.path));
    }, paths);
    this.observe(id, "revoked", "grant_committed");
    return async () => this.storage.revoked?.([...new Set([...paths, ...removed])]);
  }
}

export function folderContains(root: string, path: string): boolean { return contains(root, path); }
