import { readCredentialProviders } from "../credential-store.js";
import { secretRecordId } from "../local-secret-record.js";
import { authSnapshotSchema, type AuthProvider, type AuthSnapshot, type AvailableModel } from "../../shared/auth-types.js";
import { BUILTIN_API_PROVIDERS, OAUTH_PROVIDERS } from "../../shared/provider-catalog.js";
import { isCredentialStorageError, parseUserFacingError } from "../../shared/user-error.js";
import type { OmpCustomConnection, OmpCustomConnectionStatus } from "../../shared/omp-connections.js";

interface SnapshotReads {
  credentials: { listProviders(): Promise<string[]> };
  listCustom(): Promise<OmpCustomConnectionStatus[]>;
  listCustomMetadata?(): Promise<OmpCustomConnection[]>;
  getCatalog?(providerId: string): Promise<{ models: AvailableModel[]; selectedModel: string | null }>;
  oauth?: { snapshot(): Promise<AuthSnapshot> };
}

/** A failed secret read is explicit; public metadata and unrelated errors keep their meaning. */
export async function readAuthSnapshot(options: SnapshotReads): Promise<AuthSnapshot> {
  const issues = new Map<string, NonNullable<AuthSnapshot["storageIssues"]>[number]>();
  async function read<T>(store: "credential-store" | "oauth-vault", action: () => Promise<T>, fallback: () => T | Promise<T>): Promise<T> {
    try { return await action(); }
    catch (error) {
      if (!isCredentialStorageError(error)) throw error;
      const code = parseUserFacingError(error)!.code as NonNullable<AuthSnapshot["storageIssues"]>[number]["code"];
      issues.set(store, { store, code });
      return fallback();
    }
  }
  const [saved, custom, catalogs, oauth] = await Promise.all([
    read("credential-store", () => readCredentialProviders(options.credentials), () => ({ providers: [], unavailableRecordIds: [] })),
    options.listCustomMetadata
      ? options.listCustomMetadata().then(rows => rows.map(item => ({ ...item, configured: false })))
      : read("credential-store", () => options.listCustom(), () => []),
    Promise.all(Object.keys(BUILTIN_API_PROVIDERS).map(async id => [id, await options.getCatalog?.(id)] as const)),
    options.oauth ? read("oauth-vault", () => options.oauth!.snapshot(), async () => ({
      providers: await Promise.all(Object.entries(OAUTH_PROVIDERS).map(async ([providerId, details]) => ({
        providerId, name: details.name, kind: "oauth" as const, builtin: true, custom: false,
        status: "unavailable" as const, credentialType: "oauth" as const,
        modelsFetched: false, models: (await options.getCatalog?.(providerId))?.models ?? [],
      }))), login: null, error: null,
    })) : undefined,
  ]);
  const unavailable = issues.has("credential-store");
  const configured = new Set(saved.providers), catalogByProvider = new Map(catalogs);
  const failedRecords = new Set(saved.unavailableRecordIds);
  function credentialUnavailable(providerId: string, ref = providerId): boolean {
    if (failedRecords.has(secretRecordId("credential", ref))) {
      issues.set(`credential-store:${providerId}`, { store: "credential-store", code: "secure_storage_access_failed", providerId });
      return true;
    }
    return unavailable;
  }
  for (const issue of oauth?.storageIssues ?? []) issues.set(`${issue.store}:${issue.providerId ?? ""}`, issue);
  const providers: AuthProvider[] = [
    ...Object.entries(OAUTH_PROVIDERS).filter(([id]) => !BUILTIN_API_PROVIDERS[id]).map(([providerId, details]) => ({
      providerId, name: details.name, kind: "oauth" as const, builtin: true, custom: false,
      status: "unconfigured" as const, modelsFetched: false, models: [],
    })),
    ...Object.entries(BUILTIN_API_PROVIDERS).map(([providerId, details]) => ({
      providerId, name: details.name, kind: "api_key" as const, builtin: true, custom: false,
      status: credentialUnavailable(providerId) ? "unavailable" as const : configured.has(providerId) ? "configured" as const : "unconfigured" as const,
      credentialType: configured.has(providerId) || failedRecords.has(secretRecordId("credential", providerId)) ? "api_key" as const : undefined,
      baseUrl: details.defaultBaseUrl, api: details.api,
      modelsFetched: Boolean(catalogByProvider.get(providerId)?.models.length),
      models: catalogByProvider.get(providerId)?.models ?? [],
    })),
    ...custom.map(item => ({
      providerId: item.providerId, name: item.label, kind: "api_key" as const, builtin: false, custom: true,
      status: credentialUnavailable(item.providerId, `custom.${item.providerId}`) ? "unavailable" as const : (options.listCustomMetadata ? configured.has(`custom.${item.providerId}`) : item.configured) ? "configured" as const : "unconfigured" as const,
      credentialType: (options.listCustomMetadata ? configured.has(`custom.${item.providerId}`) : item.configured) ? "api_key" as const : undefined,
      baseUrl: item.baseUrl, api: item.api, modelsFetched: item.models.length > 0, models: item.models,
      ...(item.imageModels?.length ? { imageModels: item.imageModels } : {}), ...(item.imageModel ? { imageModel: item.imageModel } : {}),
    })),
  ];
  if (oauth) for (const row of oauth.providers) {
    const index = providers.findIndex(item => item.providerId === row.providerId);
    if (index < 0) providers.push(row);
    else if (row.credentialType === "oauth" || ["logging_in", "needs_reauth"].includes(row.status)) {
      providers[index] = row;
      // An active OAuth connection does not consume the provider's unused API key.
      if (row.credentialType === "oauth") issues.delete(`credential-store:${row.providerId}`);
    }
  }
  providers.sort((a, b) => a.kind !== b.kind ? a.kind === "oauth" ? -1 : 1
    : a.builtin !== b.builtin ? a.builtin ? -1 : 1 : a.name.localeCompare(b.name));
  return authSnapshotSchema.parse({ providers, login: oauth?.login ?? null,
    error: issues.size ? (unavailable ? "本地凭据文件暂时不可用。可继续查看历史；请重试读取或打开 Doctor 保存诊断记录。"
      : "部分连接的凭据暂时不可用，其他连接仍可使用。请重试读取或打开 Doctor 保存诊断记录。") : oauth?.error ?? null,
    ...(issues.size ? { storageIssues: [...issues.values()] } : {}),
  });
}
