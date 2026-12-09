import { refreshOAuthModelCatalog } from "./oauth-model-catalog.js";
import { KeyedAsyncSerialQueue } from "../async-serial-queue.js";
import { isCredentialStorageError, parseUserFacingError } from "../../shared/user-error.js";
import { randomUUID } from "node:crypto";
import {
  authSnapshotSchema,
  type AuthCommand,
  type AuthSnapshot,
  type AvailableModel,
} from "../../shared/auth-types.js";
import { OAUTH_PROVIDERS } from "../../shared/provider-catalog.js";
import { OmpOAuthBroker } from "./oauth-broker.js";
import type { OmpOAuthVault } from "./oauth-vault.js";
import type { OmpOAuthProcess } from "./oauth-process.js";
import {
  parseOAuthProvider,
  OAuthOperationError,
  type OAuthFailure,
  type OAuthCredential,
  type OmpOAuthProvider,
} from "./oauth-wire.js";

type CredentialProcess = Pick<
  OmpOAuthProcess,
  "login" | "cancel" | "close" | "subscribe" | "models" | "broker"
> &
  Partial<Pick<OmpOAuthProcess, "subscribeFailure">>;
type LoginPhase = "prepare" | "native_login" | "vault_read" | "vault_commit" | "catalog" | "complete" | "cancel";
type Options = {
  observeLogin?(fact: { operationId: string; provider: OmpOAuthProvider; phase: LoginPhase; outcome: "succeeded" | "failed" | "cancelled"; reason: OAuthFailure["reason"]; httpStatus?: number; rejection?: OAuthFailure["rejection"] }): void;
  vault: Pick<OmpOAuthVault, "read" | "commit" | "clear" | "markNeedsReauth"> & Partial<Pick<OmpOAuthVault, "readMetadata">>;
  createProcess(
    provider: OmpOAuthProvider,
    entry: { revision: number; credential: OAuthCredential | null },
    commit: (
      provider: OmpOAuthProvider,
      revision: number,
      credential: OAuthCredential | null,
      attemptId?: string,
    ) => Promise<number>,
    signal: AbortSignal,
  ): Promise<CredentialProcess>;
  openExternal(url: string): Promise<void>;
  saveModels(provider: string, models: AvailableModel[], activate?: boolean): Promise<void>;
  getModels?(provider: string): Promise<AvailableModel[]>;
  onRevoke?(provider: OmpOAuthProvider): Promise<void>;
};
type Attempt = {
  id: string;
  provider: OmpOAuthProvider;
  method: "browser" | "device_code";
  cancelled: boolean;
  process?: CredentialProcess;
};
const providers = Object.keys(OAUTH_PROVIDERS).map(parseOAuthProvider);

function requireActiveProvider(providerId: string): OmpOAuthProvider {
  const provider = parseOAuthProvider(providerId);
  if (!providers.includes(provider)) throw new Error("此服务商仅支持 API Key，请在模型设置中配置。");
  return provider;
}

/** Adapts original auth state only. All credentials remain private to Main/Bun. */
export class OmpOAuthManager {
  private processes = new Map<OmpOAuthProvider, Promise<CredentialProcess>>();
  private startups = new Map<OmpOAuthProvider, AbortController>();
  private epochs = new Map<OmpOAuthProvider, number>();
  private readonly writes = new KeyedAsyncSerialQueue<OmpOAuthProvider>();
  private disabled = new Set<OmpOAuthProvider>();
  private listeners = new Set<() => void>();
  private attempt?: Attempt;
  private login: AuthSnapshot["login"] = null;
  private error: string | null = null;
  private closed = false;
  private broker: OmpOAuthBroker;
  constructor(private readonly options: Options) {
    this.broker = new OmpOAuthBroker({
      getProcess: (provider) => this.getProcess(provider),
    });
  }
  readQuota(provider: OmpOAuthProvider): Promise<unknown> {
    return this.getProcess(provider).then(process => process.broker("GET", "/v1/usage"));
  }
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  async snapshot(): Promise<AuthSnapshot> {
    const storageIssues: NonNullable<AuthSnapshot["storageIssues"]>[number][] = [];
    const rows = await Promise.all(
      providers.map(async (provider) => {
        try {
          const metadata = await this.options.vault.readMetadata?.(provider);
          const entry = metadata ? undefined : await this.options.vault.read(provider);
          const hasCredential = metadata ? metadata.state === "live" : !!entry?.credential;
          const needsReauth = metadata ? metadata.metadata.needsReauth === true : entry?.needsReauth;
          const active = this.attempt?.provider === provider;
          return {
            providerId: provider,
            name: OAUTH_PROVIDERS[provider].name,
            kind: "oauth" as const,
            builtin: true,
            custom: false,
            status: active
              ? ("logging_in" as const)
              : this.disabled.has(provider) || needsReauth
                ? ("needs_reauth" as const)
                : hasCredential
                  ? ("configured" as const)
                  : ("unconfigured" as const),
            quotaIdentity: String(this.epochs.get(provider) ?? 0),
            credentialType: hasCredential ? ("oauth" as const) : undefined,
            modelsFetched: false,
            models: (await this.options.getModels?.(provider)) ?? [],
          };
        } catch (error) {
          if (!isCredentialStorageError(error)) throw error;
          const code = parseUserFacingError(error)!.code as "secure_storage_unavailable" | "secure_storage_access_failed";
          storageIssues.push({ store: "oauth-vault", code, providerId: provider });
          return { providerId: provider, name: OAUTH_PROVIDERS[provider].name, kind: "oauth" as const,
            builtin: true, custom: false, status: "unavailable" as const, credentialType: "oauth" as const,
            modelsFetched: false, models: (await this.options.getModels?.(provider)) ?? [] };
        }
      }),
    );
    return authSnapshotSchema.parse({
      providers: rows,
      login: this.login,
      error: this.error,
      ...(storageIssues.length ? { storageIssues } : {}),
    });
  }
  async execute(
    command: Extract<AuthCommand, { action: "login" | "cancel" | "logout" }>,
  ): Promise<AuthSnapshot> {
    if (this.closed) throw new Error("OAuth 授权服务已关闭。");
    if (command.action === "cancel") {
      const attempt = this.attempt;
      if (attempt) {
        attempt.cancelled = true;
        this.attempt = undefined;
        await this.invalidate(attempt.provider);
        await attempt.process?.cancel(attempt.id);
        this.login = {
          providerId: attempt.provider,
          type: "oauth",
          status: "cancelled",
          message: "授权已取消。",
        };
        this.error = null;
        this.observe(attempt, "cancel", "cancelled");
        this.emit();
      }
      return this.snapshot();
    }
    const provider = requireActiveProvider(command.providerId);
    if (command.action === "logout") {
      await this.clear(provider);
      return this.snapshot();
    }
    if (
      command.type !== "oauth" ||
      !OAUTH_PROVIDERS[provider].methods.includes(command.oauthMethod ?? "browser")
    )
      throw new Error("该供应商不支持此授权方式。");
    if (this.attempt) await this.execute({ action: "cancel" });
    await this.invalidate(provider);
    const attempt: Attempt = {
      id: randomUUID(),
      provider,
      method: command.oauthMethod ?? "browser",
      cancelled: false,
    };
    this.attempt = attempt;
    this.disabled.delete(provider);
    this.login = {
      providerId: provider,
      type: "oauth",
      status: "logging_in",
      message: "正在等待授权…",
    };
    this.error = null;
    this.emit();
    let phase: LoginPhase = "prepare";
    try {
      const entry = await this.options.vault.read(provider);
      const process = await this.makeProcess(provider, entry);
      attempt.process = process;
      if (this.attempt !== attempt || attempt.cancelled) {
        await process.close();
        throw new Error();
      }
      process.subscribe((event) => {
        if (
          this.attempt !== attempt ||
          event.attemptId !== attempt.id ||
          event.providerId !== provider
        )
          return;
        if (event.type === "auth") {
          try {
            const url = this.authUrl(event.url);
            if (attempt.method === "device_code") {
              const code = event.instructions?.match(
                /^Enter code: ([A-Za-z0-9-]{1,40})$/,
              )?.[1];
              if (!code) throw new Error();
              this.login = {
                providerId: provider,
                type: "oauth",
                status: "logging_in",
                message: "正在等待授权…",
                deviceCode: { userCode: code, verificationUri: url },
              };
            } else {
              this.login = {
                providerId: provider,
                type: "oauth",
                status: "logging_in",
                message: "正在等待浏览器授权…",
                authUrl: url,
              };
              void this.options.openExternal(url).catch(() => {
                void this.execute({ action: "cancel" }).catch(() => undefined);
              });
            }
            this.emit();
          } catch {
            void this.execute({ action: "cancel" }).catch(() => undefined);
          }
        }
      });
      phase = "native_login";
      await process.login(attempt.method, attempt.id);
      if (this.attempt !== attempt || attempt.cancelled) throw new Error();
      phase = "vault_read";
      const saved = await this.options.vault.read(provider);
      if (!saved.credential) throw new Error();
      let models: AvailableModel[] = [];
      phase = "catalog";
      try {
        models = await process.models(false);
        await this.options.saveModels(provider, models);
      } catch {
        /* Saved authorization remains valid if catalog discovery fails. */
      }
      try {
        const refreshed = await process.models(true);
        if (refreshed.length) {
          models = refreshed;
          await this.options.saveModels(provider, models);
        }
      } catch {
        /* Keep the native authenticated fallback catalog. */
      }
      if (this.attempt !== attempt || attempt.cancelled) throw new Error();
      this.attempt = undefined;
      this.login = {
        providerId: provider,
        type: "oauth",
        status: "configured",
        message: models.length
          ? "已授权。"
          : "已授权，暂时无法获取模型，可稍后刷新。",
      };
      this.error = null;
      this.observe(attempt, "complete", "succeeded");
      this.emit();
    } catch (error) {
      if (this.attempt === attempt) {
        const failure = error instanceof OAuthOperationError ? error.failure : undefined;
        const message = error instanceof OAuthOperationError ? error.message : "授权失败，请重新尝试。";
        this.observe(attempt, failure?.phase ?? phase, "failed", failure?.reason, failure?.httpStatus, failure?.rejection);
        this.attempt = undefined;
        this.login = {
          providerId: provider,
          type: "oauth",
          status: "failed",
          message,
        };
        this.error = message;
        await this.invalidate(provider);
        this.emit();
      }
    }
    return this.snapshot();
  }
  async configuredProviders(): Promise<string[]> {
    const snapshot = await this.snapshot();
    return snapshot.providers
      .filter((row) => row.status === "configured")
      .map((row) => row.providerId);
  }
  async hasCredential(providerId: string): Promise<boolean> {
    if (!providers.includes(providerId as OmpOAuthProvider)) return false;
    const provider = parseOAuthProvider(providerId);
    if (
      this.closed ||
      this.disabled.has(provider) ||
      this.attempt?.provider === provider
    )
      return false;
    const entry = await this.options.vault.read(provider);
    return !!entry.credential && !entry.needsReauth;
  }
  async ownsCredential(providerId: string): Promise<boolean> {
    if (!providers.includes(providerId as OmpOAuthProvider)) return false;
    return !!(await this.options.vault.read(providerId)).credential;
  }
  async environment(
    sessionId: string,
    providerId: string,
  ): Promise<Record<string, string> | null> {
    if (!(await this.ownsCredential(providerId))) return null;
    if (!(await this.hasCredential(providerId)))
      throw new Error("账户授权不可用，请重新授权。");
    const auth = await this.broker.attach(sessionId, providerId);
    return {
      OMP_AUTH_BROKER_URL: auth.url,
      OMP_AUTH_BROKER_TOKEN: auth.token,
      OMP_AUTH_BROKER_SNAPSHOT_TTL_MS: "0",
    };
  }
  detach(sessionId: string): Promise<void> {
    return this.broker.detach(sessionId);
  }
  async refreshModels(providerId: string, required?: readonly string[]): Promise<AvailableModel[]> {
    const provider = requireActiveProvider(providerId);
    return refreshOAuthModelCatalog({
      ready: () => this.hasCredential(provider),
      read: async () => (await this.getProcess(provider)).models(true),
      epoch: () => this.epochs.get(provider),
      save: models => this.options.saveModels(provider, models, false),
    }, required);
  }
  async clear(providerId: string): Promise<void> {
    const provider = requireActiveProvider(providerId);
    if (this.attempt?.provider === provider) {
      this.attempt.cancelled = true;
      this.attempt = undefined;
    }
    this.disabled.add(provider);
    await this.invalidate(provider);
    try {
      await this.serialize(provider, async () => {
        const entry = await this.options.vault.read(provider);
        await this.options.vault.clear(provider, entry.revision);
      });
      this.disabled.delete(provider);
      this.login = null;
      this.error = null;
    } catch {
      this.error = "清除授权失败，当前授权已停止使用，请重试。";
      this.emit();
      throw new Error(this.error);
    }
    this.emit();
  }
  async shutdown(): Promise<void> {
    this.closed = true;
    if (this.attempt) this.attempt.cancelled = true;
    this.attempt = undefined;
    for (const provider of providers) await this.invalidate(provider);
    await this.broker.shutdown();
    await this.writes.drainAll();
    this.listeners.clear();
  }
  private async getProcess(
    provider: OmpOAuthProvider,
  ): Promise<CredentialProcess> {
    if (!(await this.hasCredential(provider)))
      throw new Error("OAuth 授权不可用，请重新授权。");
    if (!this.processes.has(provider)) {
      const entry = await this.options.vault.read(provider);
      if (!this.processes.has(provider))
        await this.makeProcess(provider, entry);
    }
    return this.processes.get(provider)!;
  }
  private makeProcess(
    provider: OmpOAuthProvider,
    entry: { revision: number; credential: OAuthCredential | null },
  ): Promise<CredentialProcess> {
    const epoch = this.epochs.get(provider) ?? 0;
    const startup = new AbortController();
    this.startups.set(provider, startup);
    const operation = this.options.createProcess(
      provider,
      entry,
      (id, revision, credential, attemptId) =>
        this.serialize(provider, async () => {
          const current = () =>
            !this.closed &&
            !this.disabled.has(provider) &&
            (this.epochs.get(provider) ?? 0) === epoch &&
            (!attemptId || this.attempt?.id === attemptId);
          if (id !== provider || !current())
            throw new Error("OAuth 授权操作已失效。");
          const previous = await this.options.vault.read(provider);
          if (!credential) {
            // Native invalid_grant removes the active row; it is not an explicit
            // user switch to another stored authentication method.
            try {
              await this.options.vault.markNeedsReauth(provider, revision);
            } finally {
              if (!this.closed && (this.epochs.get(provider) ?? 0) === epoch) {
                this.disabled.add(provider);
                this.markLoginNeedsReauth(provider);
                void this.invalidate(provider)
                  .then(() => this.emit())
                  .catch(() => this.emit());
              }
            }
            throw new Error("OAuth 授权已失效，请重新授权。");
          }
          const next = await this.options.vault.commit(
            provider,
            revision,
            credential,
          );
          if (!current()) {
            if (previous.credential) {
              const restored = await this.options.vault.commit(
                provider,
                next,
                previous.credential,
              );
              if (previous.needsReauth)
                await this.options.vault.markNeedsReauth(provider, restored);
            } else await this.options.vault.clear(provider, next);
            throw new Error("OAuth 授权操作已失效。");
          }
          return next;
        }),
      startup.signal,
    );
    void operation.then(
      () => {
        if (this.startups.get(provider) === startup)
          this.startups.delete(provider);
      },
      () => {
        if (this.startups.get(provider) === startup)
          this.startups.delete(provider);
      },
    );
    this.processes.set(provider, operation);
    void operation.then(
      (process) =>
        process.subscribeFailure?.(() => {
          if (
            this.closed ||
            (this.epochs.get(provider) ?? 0) !== epoch ||
            this.processes.get(provider) !== operation
          )
            return;
          this.disabled.add(provider);
          this.markLoginNeedsReauth(provider);
          void this.invalidate(provider)
            .then(() => this.emit())
            .catch(() => this.emit());
        }),
      () => undefined,
    );
    void operation.catch(() => {
      if (this.processes.get(provider) === operation)
        this.processes.delete(provider);
    });
    return operation;
  }
  private markLoginNeedsReauth(provider: OmpOAuthProvider): void {
    if (this.login?.providerId === provider)
      this.login = {
        providerId: provider,
        type: "oauth",
        status: "needs_reauth",
        message: "账户授权已失效，请重新授权。",
      };
  }
  private async invalidate(provider: OmpOAuthProvider): Promise<void> {
    this.epochs.set(provider, (this.epochs.get(provider) ?? 0) + 1);
    const process = this.processes.get(provider);
    this.processes.delete(provider);
    this.startups.get(provider)?.abort();
    this.startups.delete(provider);
    await this.broker.revoke(provider);
    await this.options.onRevoke?.(provider);
    await process?.then((value) => value.close()).catch(() => undefined);
    await this.writes.drain(provider);
  }
  private authUrl(raw: string): string {
    const url = new URL(raw);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      !["accounts.x.ai", "auth.x.ai", "x.ai"].includes(url.hostname) ||
      url.port
    )
      throw new Error();
    return url.toString();
  }
  private emit(): void {
    for (const listener of this.listeners) listener();
  }
  private observe(attempt: Attempt, phase: LoginPhase, outcome: "succeeded" | "failed" | "cancelled", reason: OAuthFailure["reason"] = "unknown", httpStatus?: number, rejection?: OAuthFailure["rejection"]): void {
    try {
      this.options.observeLogin?.({ operationId: attempt.id, provider: attempt.provider, phase, outcome, reason, ...(httpStatus ? { httpStatus } : {}), ...(rejection ? { rejection } : {}) });
    } catch { /* Logging cannot change authorization or persistence. */ }
  }
  private serialize<T>(
    provider: OmpOAuthProvider,
    operation: () => Promise<T>,
  ): Promise<T> {
    return this.writes.run(provider, operation);
  }
}
