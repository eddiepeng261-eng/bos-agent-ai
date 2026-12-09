import { UserFacingError } from "../shared/user-error.js";
import { PartialSecretListingError } from "./local-secret-record.js";
import type { LocalSecretStore } from "./local-secret-store.js";

export type CredentialStoreErrorCode = "secure_storage_unavailable" | "secure_storage_access_failed";

export class CredentialStoreError extends UserFacingError {
  constructor(readonly code: CredentialStoreErrorCode, message: string, cause?: unknown) {
    super({ kind: code === "secure_storage_unavailable" ? "unavailable" : "failed", outcome: "unknown", reason: message, code }, cause);
    this.name = "CredentialStoreError";
  }
}

function validProvider(provider: string): string {
  const normalized = provider.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(normalized)) throw new Error("invalid credential provider id");
  return normalized;
}

/** Preserves the Main credential API while storing each secret in its own encrypted record. */
export class CredentialStore {
  constructor(private readonly secrets: LocalSecretStore) {}

  async set(provider: string, credential: string): Promise<void> {
    const key = validProvider(provider);
    if (typeof credential !== "string" || credential.length === 0 || credential.length > 8192 || /[\u0000\r\n]/.test(credential))
      throw new Error("credential value is invalid");
    const current = await this.secrets.readMetadata("credential", key);
    await this.secrets.write("credential", key, credential, (current?.revision ?? 0) + 1);
  }

  async get(provider: string): Promise<string | undefined> {
    const key = validProvider(provider);
    const record = await this.secrets.read("credential", key);
    return typeof record?.value === "string" ? record.value : undefined;
  }

  async delete(provider: string): Promise<void> {
    const key = validProvider(provider);
    const current = await this.secrets.readMetadata("credential", key);
    if (!current || current.state === "tombstone") return;
    await this.secrets.tombstone("credential", key, current.revision + 1);
  }

  async listProviders(): Promise<string[]> {
    try { return (await this.secrets.listMetadata("credential")).map(record => validProvider(record.ref)); }
    catch (error) {
      if (error instanceof PartialSecretListingError) throw new CredentialListingError(
        error.records.map(record => validProvider(record.ref)), error.unavailableRecordIds,
      );
      throw error;
    }
  }
}

export class CredentialListingError extends CredentialStoreError {
  constructor(readonly providers: readonly string[], readonly unavailableRecordIds: readonly string[]) {
    super("secure_storage_access_failed", "部分凭据记录无法读取。其他连接仍可使用。");
  }
}

/** Preserve partial failures for status projections; store-wide failures still reject. */
export async function readCredentialProviders(credentials: Pick<CredentialStore, "listProviders">): Promise<{
  providers: readonly string[]; unavailableRecordIds: readonly string[];
}> {
  try { return { providers: await credentials.listProviders(), unavailableRecordIds: [] }; }
  catch (error) {
    if (error instanceof CredentialListingError) return { providers: error.providers, unavailableRecordIds: error.unavailableRecordIds };
    throw error;
  }
}
