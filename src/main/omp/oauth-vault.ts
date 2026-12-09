import { z } from "zod";
import { AsyncSerialQueue } from "../async-serial-queue.js";
import { CredentialStoreError } from "../credential-store.js";
import type { LocalSecretStore, SecretRecordMetadata } from "../local-secret-store.js";
import {
  OAUTH_DOCUMENT_LIMIT,
  oauthCredentialSchema,
  parseOAuthCredential,
  parseOAuthProvider,
  parseOAuthRevision,
  type OAuthCredential,
} from "./oauth-wire.js";

const entrySchema = z.object({ credential: oauthCredentialSchema.nullable() }).strict();
type Entry = { revision: number; credential: OAuthCredential | null; needsReauth?: boolean };

/** Main-owned per-provider OAuth records with the existing revision/CAS contract. */
export class OmpOAuthVault {
  private readonly queue = new AsyncSerialQueue();
  constructor(private readonly secrets: LocalSecretStore) {}

  async read(providerId: string): Promise<Entry> {
    const provider = parseOAuthProvider(providerId);
    return this.serialize(async () => {
      const record = await this.secrets.read("model-oauth", provider);
      if (!record) return { revision: 0, credential: null };
      if (record.metadata.kind !== "model-oauth") throw storageError();
      const needsReauth = record.metadata.metadata.needsReauth === true;
      if (record.metadata.state === "tombstone") return { revision: record.metadata.revision, credential: null };
      const parsed = entrySchema.safeParse(record.value);
      if (!parsed.success || !parsed.data.credential || Buffer.byteLength(JSON.stringify(parsed.data)) > OAUTH_DOCUMENT_LIMIT) throw storageError();
      return { revision: record.metadata.revision, credential: parseOAuthCredential(parsed.data.credential), ...(needsReauth ? { needsReauth: true } : {}) };
    });
  }

  async readMetadata(providerId: string): Promise<Pick<SecretRecordMetadata, "revision" | "state" | "metadata">> {
    const provider = parseOAuthProvider(providerId);
    return this.serialize(async () => {
      const record = await this.secrets.readMetadata("model-oauth", provider);
      return record ? { revision: record.revision, state: record.state, metadata: record.metadata } : { revision: 0, state: "tombstone", metadata: {} };
    });
  }

  commit(providerId: string, expectedRevision: number, credential: OAuthCredential): Promise<number> {
    return this.update(providerId, expectedRevision, parseOAuthCredential(credential), false);
  }

  clear(providerId: string, expectedRevision: number): Promise<number> {
    return this.update(providerId, expectedRevision, null, false);
  }

  async markNeedsReauth(providerId: string, expectedRevision: number): Promise<number> {
    const provider = parseOAuthProvider(providerId), expected = parseOAuthRevision(expectedRevision);
    return this.serialize(async () => {
      const current = await this.readUnsafe(provider);
      if (!current.credential || current.revision !== expected) throw new Error("OAuth 凭据版本已变化，请重新授权。");
      const revision = parseOAuthRevision(expected + 1);
      await this.write(provider, current.credential, revision, true);
      return revision;
    });
  }

  private update(providerId: string, expectedRevision: number, credential: OAuthCredential | null, needsReauth: boolean): Promise<number> {
    const provider = parseOAuthProvider(providerId), expected = parseOAuthRevision(expectedRevision);
    return this.serialize(async () => {
      const current = await this.readUnsafe(provider);
      if (current.revision !== expected) throw new Error("OAuth 凭据版本已变化，请重新授权。");
      const revision = parseOAuthRevision(expected + 1);
      if (credential) await this.write(provider, credential, revision, needsReauth);
      else await this.secrets.tombstone("model-oauth", provider, revision);
      return revision;
    });
  }

  private async readUnsafe(provider: string): Promise<Entry> {
    const record = await this.secrets.read("model-oauth", provider);
    if (!record) return { revision: 0, credential: null };
    if (record.metadata.state === "tombstone") return { revision: record.metadata.revision, credential: null };
    const parsed = entrySchema.safeParse(record.value);
    if (!parsed.success || !parsed.data.credential) throw storageError();
    return { revision: record.metadata.revision, credential: parseOAuthCredential(parsed.data.credential), ...(record.metadata.metadata.needsReauth === true ? { needsReauth: true } : {}) };
  }

  private async write(provider: string, credential: OAuthCredential, revision: number, needsReauth: boolean): Promise<void> {
    const value = { credential: parseOAuthCredential(credential) };
    if (Buffer.byteLength(JSON.stringify(value)) > OAUTH_DOCUMENT_LIMIT) throw storageError();
    await this.secrets.write("model-oauth", provider, value, revision, needsReauth ? { needsReauth: true } : {});
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    return this.queue.run(operation);
  }
}

function storageError(): CredentialStoreError {
  return new CredentialStoreError("secure_storage_access_failed", "OAuth 凭据记录无效或无法读取。请保留现有数据并打开 Doctor 保存诊断记录。");
}
