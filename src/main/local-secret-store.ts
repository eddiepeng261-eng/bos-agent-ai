import { createCipheriv, createDecipheriv, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { constants } from "node:fs";
import { chmod, lstat, mkdir, open, readdir, rm } from "node:fs/promises";
import { renameReplacingFile } from "../infrastructure/atomic-file.js";
import { AsyncSerialQueue } from "./async-serial-queue.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { CredentialStoreError } from "./credential-store.js";
import type { CredentialStorageFact } from "../shared/credential-diagnostics.js";

import { aad, publicMetadata, validRef, validMetadata, isRecordHeader, secretRecordId, PartialSecretListingError,
  type RecordHeader, type SecretKind, type SecretState, type SecretMetadata, type SecretRecordMetadata } from "./local-secret-record.js";
export type { SecretKind, SecretState, SecretMetadata, SecretRecordMetadata } from "./local-secret-record.js";

const execFileAsync = promisify(execFile);
const ROOT_KEY_NAME = ".machine-key";
const MAX_RECORD_BYTES = 1024 * 1024;
export type LocalSecretObserver = (fact: Pick<CredentialStorageFact, "store" | "operation" | "reasonCode" | "errorType" | "nativeCode">) => void;

/** Main-owned per-record encrypted storage. */
export class LocalSecretStore {
  private readonly queue = new AsyncSerialQueue();
  private keyPromise?: Promise<Buffer>;
  constructor(private readonly directory: string, private readonly observe: LocalSecretObserver = () => undefined) {}

  async read(kind: SecretKind, ref: string): Promise<{ metadata: SecretRecordMetadata; value: unknown } | undefined> {
    return this.serialize(async () => {
      try {
        const record = await this.readRecord(kind, ref);
        if (!record) return undefined;
        const key = await this.loadKey(false);
        const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(record.nonce, "base64"));
        decipher.setAAD(aad(record));
        decipher.setAuthTag(Buffer.from(record.tag, "base64"));
        const plain = Buffer.concat([decipher.update(Buffer.from(record.ciphertext, "base64")), decipher.final()]).toString("utf8");
        if (record.state === "tombstone" && plain !== "") throw new Error("invalid tombstone payload");
        return { metadata: publicMetadata(record), value: record.state === "tombstone" ? null : JSON.parse(plain) as unknown };
      } catch (error) {
        this.report(kind, "record_read", error);
        throw storageError("凭据记录认证失败或内容无效。请保留数据并打开 Doctor 保存诊断记录。", error);
      }
    });
  }

  async readMetadata(kind: SecretKind, ref: string): Promise<SecretRecordMetadata | undefined> {
    return this.serialize(async () => {
      try {
        const record = await this.readRecord(kind, ref);
        if (record) await this.checkRootKeyHeader();
        return record ? publicMetadata(record) : undefined;
      }
      catch (error) { this.report(kind, "record_read", error); throw error; }
    });
  }

  async listMetadata(kind: SecretKind): Promise<SecretRecordMetadata[]> {
    return this.serialize(async () => {
      try {
        try { await this.ensureDirectory(false); }
        catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
        const entries = await readdir(this.directory, { withFileTypes: true });
        const result: SecretRecordMetadata[] = [], unavailableRecordIds: string[] = [];
        for (const entry of entries) {
          if (!entry.name.endsWith(".json")) continue;
          try {
            const record = await this.readRecordFile(join(this.directory, entry.name));
            if (record.kind === kind && record.state === "live") result.push(publicMetadata(record));
          } catch (error) {
            this.report(kind, "record_list", error);
            unavailableRecordIds.push(entry.name.slice(0, -5));
          }
        }
        if (entries.some(entry => entry.name.endsWith(".json"))) await this.checkRootKeyHeader();
        result.sort((a, b) => a.ref.localeCompare(b.ref));
        if (unavailableRecordIds.length) throw new PartialSecretListingError(result, unavailableRecordIds);
        return result;
      } catch (error) {
        if (error instanceof PartialSecretListingError) throw error;
        this.report(kind, "record_list", error);
        throw storageError("本地凭据记录列表无法读取。", error);
      }
    });
  }

  async write(kind: SecretKind, ref: string, value: unknown, revision: number, metadata: SecretMetadata = {}): Promise<void> {
    return this.serialize(async () => this.writeRecord(kind, ref, "live", value, revision, metadata));
  }

  async tombstone(kind: SecretKind, ref: string, revision: number, metadata: SecretMetadata = {}): Promise<void> {
    return this.serialize(async () => this.writeRecord(kind, ref, "tombstone", null, revision, metadata));
  }

  private async writeRecord(kind: SecretKind, ref: string, state: SecretState, value: unknown, revision: number, metadata: SecretMetadata): Promise<void> {
    if (!validRef(ref) || !Number.isSafeInteger(revision) || revision < 0 || !validMetadata(metadata)) throw new Error("invalid secret record");
    await this.ensureDirectory(true);
    const key = await this.loadKey(true);
    const header = { version: 1 as const, kind, ref, revision, state, metadata: Object.freeze({ ...metadata }) };
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(aad(header));
    const ciphertext = state === "live" ? Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]) : (cipher.final(), Buffer.alloc(0));
    const record: RecordHeader = { ...header, nonce: nonce.toString("base64"), ciphertext: ciphertext.toString("base64"), tag: cipher.getAuthTag().toString("base64") };
    const target = this.recordPath(kind, ref), temporary = `${target}.${randomUUID()}.tmp`;
    try {
      await this.writePrivateFile(temporary, Buffer.from(JSON.stringify(record)));
      await renameReplacingFile(temporary, target);
      await this.enforceFilePermissions(target);
      await this.syncDirectory();
    } catch (error) {
      this.report(kind, "record_write", error);
      throw storageError("凭据记录保存失败，现有记录未确认变更。", error);
    } finally { await rm(temporary, { force: true }).catch(() => undefined); }
  }

  private async readRecord(kind: SecretKind, ref: string): Promise<RecordHeader | undefined> {
    if (!validRef(ref)) throw new Error("invalid secret reference");
    const path = this.recordPath(kind, ref);
    try { return await this.readRecordFile(path, kind, ref); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw storageError("凭据记录无法读取。请保留数据并打开 Doctor 保存诊断记录。", error);
    }
  }

  private async readRecordFile(path: string, expectedKind?: SecretKind, expectedRef?: string): Promise<RecordHeader> {
    const { info, bytes } = await this.readNoFollow(path);
    if (info.isSymbolicLink() || !info.isFile() || info.size > MAX_RECORD_BYTES) throw new Error("invalid secret record file");
    await this.checkOwnerAndMode(info, path, false);
    const value: unknown = JSON.parse(bytes.toString("utf8"));
    if (!isRecordHeader(value) || (expectedKind && value.kind !== expectedKind) || (expectedRef && value.ref !== expectedRef) ||
      this.recordPath(value.kind, value.ref) !== path) throw new Error("invalid secret record header");
    return value as RecordHeader;
  }

  private async loadKey(create: boolean): Promise<Buffer> {
    if (this.keyPromise) {
      const key = await this.keyPromise;
      await this.assertRootKeyMatches(key);
      return key;
    }
    this.keyPromise = (async () => {
      await this.ensureDirectory(false);
      const path = join(this.directory, ROOT_KEY_NAME);
      try {
        const { info, bytes: key } = await this.readNoFollow(path);
        if (info.isSymbolicLink() || !info.isFile()) throw new Error("invalid root key file");
        await this.checkOwnerAndMode(info, path, false);
        if (key.length !== 32) throw new Error("invalid root key length");
        return key;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT" || !create) throw storageError("本地凭据根密钥缺失或不可用。不会自动重建密钥。", error);
        const entries = await readdir(this.directory);
        if (entries.some(name => name.endsWith(".json") || name.endsWith(".tmp"))) throw storageError("本地凭据根密钥缺失，但目录已有记录。不会重建密钥。", error);
        const key = randomBytes(32);
        try { await this.writePrivateFile(path, key, true); }
        catch (writeError) {
          this.keyPromise = undefined;
          if ((writeError as NodeJS.ErrnoException).code === "EEXIST") {
            const { info, bytes: existing } = await this.readNoFollow(path);
            await this.checkOwnerAndMode(info, path, false);
            if (existing.length !== 32) throw storageError("本地凭据根密钥长度无效。", writeError);
            return existing;
          }
          throw storageError("本地凭据根密钥创建失败。", writeError);
        }
        await this.enforceFilePermissions(path);
        return key;
      }
    })();
    try { return await this.keyPromise; } catch (error) { this.keyPromise = undefined; throw error; }
  }

  private async checkRootKeyHeader(): Promise<void> {
    const path = join(this.directory, ROOT_KEY_NAME);
    try {
      const { info, bytes } = await this.readNoFollow(path);
      if (bytes.length !== 32) throw new Error("invalid root key file");
      await this.checkOwnerAndMode(info, path, false);
      const cachedKey = await this.keyPromise?.catch(() => undefined);
      if (cachedKey && !timingSafeEqual(bytes, cachedKey)) throw new Error("root key changed");
    } catch (error) {
      const message = (error as Error).message;
      throw storageError(message.includes("root key") ? "本地凭据根密钥无效。" : "本地凭据根密钥缺失或无法访问。", error);
    }
  }

  private async ensureDirectory(create: boolean): Promise<void> {
    if (create) await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const info = await lstat(this.directory);
    if (info.isSymbolicLink() || !info.isDirectory()) throw storageError("本地凭据目录类型无效。", new Error());
    await this.checkOwnerAndMode(info, this.directory, true);
    if (process.platform !== "win32") await chmod(this.directory, 0o700);
    else await this.enforceWindowsAcl(this.directory, true);
  }

  private async checkOwnerAndMode(info: Awaited<ReturnType<typeof lstat>>, path: string, directory: boolean): Promise<void> {
    if (process.platform === "win32") { await this.enforceWindowsAcl(path, directory); return; }
    const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
    if (uid !== undefined && info.uid !== uid) throw storageError("本地凭据文件所有者不匹配。", new Error());
    const expected = directory ? 0o700 : 0o600;
    if ((Number(info.mode) & 0o777) !== expected) await chmod(path, expected);
  }

  private async enforceFilePermissions(path: string): Promise<void> {
    const info = await lstat(path);
    if (info.isSymbolicLink() || !info.isFile()) throw storageError("本地凭据记录类型无效。", new Error());
    await this.checkOwnerAndMode(info, path, false);
  }

  private async readNoFollow(path: string): Promise<{ info: Awaited<ReturnType<typeof lstat>>; bytes: Buffer }> {
    const noFollow = process.platform === "win32" ? 0 : (constants as typeof constants & { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0;
    const before = await lstat(path);
    if (before.isSymbolicLink() || !before.isFile()) throw new Error("invalid secret file type");
    const handle = await open(path, constants.O_RDONLY | noFollow);
    try {
      const info = await handle.stat();
      const after = await lstat(path);
      if (after.isSymbolicLink() || !after.isFile() || !sameFile(before, info) || !sameFile(after, info))
        throw new Error("secret file changed while opening");
      return { info, bytes: await handle.readFile() };
    } finally { await handle.close(); }
  }

  private async assertRootKeyMatches(expected: Buffer): Promise<void> {
    const path = join(this.directory, ROOT_KEY_NAME);
    try {
      const { info, bytes } = await this.readNoFollow(path);
      await this.checkOwnerAndMode(info, path, false);
      if (bytes.length !== 32 || !timingSafeEqual(bytes, expected)) throw new Error("root key changed");
    } catch (error) {
      throw storageError("本地凭据根密钥缺失或已变化。拒绝继续读取或写入。", error);
    }
  }

  private async enforceWindowsAcl(path: string, directory: boolean): Promise<void> {
    const username = process.env.USERNAME, domain = process.env.USERDOMAIN, windir = process.env.WINDIR;
    if (!username || !windir) throw storageError("无法确认 Windows 当前用户 ACL。", new Error());
    const identity = domain ? `${domain}\\${username}` : username;
    const flags = directory ? "(OI)(CI)F" : "F";
    try {
      await execFileAsync(join(windir, "System32", "icacls.exe"), [path, "/inheritance:r", "/grant:r", `${identity}:${flags}`], { windowsHide: true, timeout: 5000 });
    } catch (error) { throw storageError("无法限制本地凭据文件的 Windows ACL。", error); }
  }

  private async writePrivateFile(path: string, data: Buffer, exclusive = false): Promise<void> {
    const handle = await open(path, constants.O_WRONLY | constants.O_CREAT | (exclusive ? constants.O_EXCL : constants.O_TRUNC), 0o600);
    try { await handle.writeFile(data); await handle.sync(); }
    finally { await handle.close(); }
    if (process.platform !== "win32") await chmod(path, 0o600);
    else await this.enforceWindowsAcl(path, false);
  }

  private async syncDirectory(): Promise<void> {
    if (process.platform === "win32") return;
    const handle = await open(this.directory, constants.O_RDONLY);
    try { await handle.sync(); } finally { await handle.close(); }
  }

  private recordPath(kind: SecretKind, ref: string): string {
    const id = secretRecordId(kind, ref);
    return join(this.directory, `${id}.json`);
  }

  private report(kind: SecretKind, operation: CredentialStorageFact["operation"], error: unknown): void {
    const outer = error && typeof error === "object" ? error as { cause?: unknown } : {};
    const candidate = outer.cause && typeof outer.cause === "object" ? outer.cause : error;
    const value = candidate && typeof candidate === "object" ? candidate as { code?: unknown; errno?: unknown; name?: unknown; message?: unknown } : {};
    const rawCode = typeof value.code === "number" ? value.code : value.errno;
    const nativeCode = typeof rawCode === "number" && Number.isInteger(rawCode) && rawCode >= -2147483648 && rawCode <= 2147483647 ? rawCode : undefined;
    const text = `${typeof value.message === "string" ? value.message : ""} ${error instanceof Error ? error.message : ""}`;
    const reasonCode: CredentialStorageFact["reasonCode"] = nativeCode === -13 || nativeCode === -1 || value.code === "EACCES" || value.code === "EPERM" ? "permission_denied"
      : text.includes("root key length") ? "root_key_invalid"
      : text.includes("root key") || text.includes("machine key") || text.includes("根密钥缺失") ? "root_key_missing"
      : text.includes("invalid secret") ? "record_invalid"
      : nativeCode !== undefined ? "file_access_failed" : "unknown";
    const errorType = ["Error", "TypeError", "RangeError"].includes(String(value.name)) ? value.name as "Error" | "TypeError" | "RangeError" : "other";
    try { this.observe({ store: kind === "credential" ? "credential-store" : "oauth-vault", operation, reasonCode, errorType, ...(nativeCode !== undefined ? { nativeCode } : {}) }); } catch { /* Diagnostics never change storage results. */ }
  }

  private serialize<T>(task: () => Promise<T>): Promise<T> {
    return this.queue.run(task);
  }
}

function sameFile(left: Awaited<ReturnType<typeof lstat>>, right: Awaited<ReturnType<typeof lstat>>): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}
function storageError(message: string, cause: unknown): CredentialStoreError { return new CredentialStoreError("secure_storage_access_failed", message, cause); }
