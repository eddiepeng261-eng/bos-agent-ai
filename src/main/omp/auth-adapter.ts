import { randomUUID } from "node:crypto";
import { modelOperationContext, recordModelOperationFailure, type ModelDiagnostics } from "../diagnostics/model-operation.js";
import { authCommandSchema, authSnapshotSchema, type AuthCommand, type AuthSnapshot, type AvailableModel, type CustomProviderInput } from "../../shared/auth-types.js";
import { BUILTIN_API_PROVIDERS, OAUTH_PROVIDERS } from "../../shared/provider-catalog.js";
import type { OmpCustomConnectionStatus } from "../../shared/omp-connections.js";
import { readCredentialProviders, type CredentialStore } from "../credential-store.js";
import type { OmpOAuthManager } from "./oauth-manager.js";
import { ModelConnectionVerifier, ConnectionVerificationError } from "./model-connection-verifier.js";
import { ConfigurationBlockedError } from "./conversation-blockers.js";
import { customOpenAiCompatibleCredentialStoreKey } from "./custom-openai-compatible-store.js";
import { readAuthSnapshot } from "./auth-snapshot.js";
import { OpenAiCompatibleCatalogError } from "./openai-compatible-catalog.js";
import { publicModelCatalog } from "./public-model-catalog.js";

type Credentials = Pick<CredentialStore, "set" | "get" | "delete" | "listProviders">;
type Options = {
  credentials: Credentials;
  modelDiagnostics?: ModelDiagnostics;
  connectionVerifier?: ModelConnectionVerifier;
  listCustom: () => Promise<OmpCustomConnectionStatus[]>;
  listCustomMetadata?: () => Promise<import("../../shared/omp-connections.js").OmpCustomConnection[]>;
  fetchOpenAiModels?: (baseUrl: string, apiKey: string, api?: CustomProviderInput["api"]) => Promise<AvailableModel[]>;
  getCatalog?: (providerId: string) => Promise<{ models: AvailableModel[]; selectedModel: string | null }>;
  saveCatalog?: (providerId: string, models: AvailableModel[], selectedModel: string | null, activate?: boolean) => Promise<void>;
  removeCatalog?: (providerId: string) => Promise<void>;
  removeCustom?: (providerId: string) => Promise<void>;
  saveCustom?: (input: CustomProviderInput) => Promise<void>;
  fetchCustomModels?: (input: CustomProviderInput) => Promise<AvailableModel[]>;
  publicModelCandidates?: (baseUrl: string) => Promise<AvailableModel[]>;
  refreshCustomModels?: (providerId: string) => Promise<AvailableModel[]>;
  oauth?:Pick<OmpOAuthManager,"snapshot"|"execute"|"refreshModels">;
  canMutate?: () => boolean;
  mutate?: (providerId: string | undefined, task: () => Promise<AuthSnapshot>) => Promise<AuthSnapshot>;
};

/** Main-only adapter for the original AuthPanel contract. No credential enters product snapshots. */
export class OmpAuthAdapter {
  constructor(private readonly options: Options) {}

  async execute(raw: AuthCommand): Promise<AuthSnapshot> {
    const command = authCommandSchema.parse(raw);
    const execute = () => {
      if (this.options.mutate && ["saveCustomProvider", "deleteCustomProvider", "logout", "refreshProviderModels"].includes(command.action)) {
        const provider = command.action === "saveCustomProvider" ? command.input.providerId : "providerId" in command ? command.providerId : undefined;
        return this.options.mutate(provider, () => this.executeCommand(command));
      }
      return this.executeCommand(command);
    };
    if (command.action !== "fetchAvailableModels" && command.action !== "refreshProviderModels") return execute();
    const operationId = randomUUID(), started = performance.now();
    try { return await execute(); }
    catch (error) {
      const input = command.action === "fetchAvailableModels" ? command.input : { providerId: command.providerId };
      if (this.options.modelDiagnostics) recordModelOperationFailure(error, { ...modelOperationContext(command.action === "fetchAvailableModels" ? "fetch_catalog" : "refresh_catalog", input),
        elapsedMs: Math.max(0, Math.round(performance.now() - started)) }, operationId, this.options.modelDiagnostics);
      if (command.action === "fetchAvailableModels" && error instanceof OpenAiCompatibleCatalogError &&
        (error.httpStatus === 404 || error.httpStatus === 405 ||
          error.requests?.some(attempt => attempt.catalogIssue === "empty_collection"))) {
        const find = this.options.publicModelCandidates ?? (baseUrl => publicModelCatalog.find(baseUrl));
        const candidates = await find(command.input.baseUrl).catch(() => []);
        if (candidates.length) {
          return authSnapshotSchema.parse({ ...(await this.snapshot()), publicModelCandidates: candidates });
        }
      }
      throw error;
    }
  }

  private async executeCommand(command: AuthCommand): Promise<AuthSnapshot> {
    switch (command.action) {
      case "cancelConnection":
        this.options.connectionVerifier?.cancel(command.requestId);
        return this.snapshot();
      case "connectProvider": {
        const builtin = command.input.providerId && BUILTIN_API_PROVIDERS[command.input.providerId];
        if (builtin && (command.input.baseUrl.replace(/\/+$/, "") !== builtin.defaultBaseUrl.replace(/\/+$/, "") || command.input.api !== builtin.api))
          throw new Error("The connection endpoint does not match the selected provider");
        if (!this.options.connectionVerifier) throw new Error("Connection verification is unavailable");
        let verifiedModel: string | undefined;
        try {
          // Reject a store-wide failure before verification; unrelated record failures remain scoped.
          await readCredentialProviders(this.options.credentials);
          if (this.options.canMutate && !this.options.canMutate())
            throw new ConnectionVerificationError("active_session");
          const snapshot = await this.options.connectionVerifier.connect(command.requestId, command.input, async (commit, verifiedInput) => {
            verifiedModel = verifiedInput.model;
            const save = async () => {
              commit();
              return this.executeCommand({ action: "saveCustomProvider", input: {
                ...verifiedInput,
                // An omitted replacement must leave the saved credential untouched.
                apiKey: command.input.apiKey ? verifiedInput.apiKey : undefined,
              } });
            };
            try {
              return this.options.mutate ? await this.options.mutate(command.input.providerId, save) : await save();
            } catch (error) {
              if (error instanceof ConfigurationBlockedError) throw new ConnectionVerificationError("active_session");
              throw error;
            }
          }, async () => {
            const providerId = command.input.providerId;
            if (!providerId) throw new ConnectionVerificationError("invalid");
            if (builtin) return this.options.credentials.get(providerId);
            const current = (await this.options.listCustom()).find(item => item.providerId === providerId);
            if (!current)
              throw new ConnectionVerificationError("invalid");
            return this.options.credentials.get(customOpenAiCompatibleCredentialStoreKey(current.providerId));
          });
          return authSnapshotSchema.parse({ ...snapshot, connectionResult: { requestId: command.requestId, status: "connected", model: verifiedModel } });
        } catch (error) {
          const code = error instanceof ConnectionVerificationError ? error.code : "save";
          return authSnapshotSchema.parse({ ...(await this.snapshot()), connectionResult: {
            requestId: command.requestId, status: code === "cancelled" ? "cancelled" : "failed", error: code,
            ...(error instanceof ConnectionVerificationError && error.detail ? { detail: error.detail } : {}),
            ...(code === "timeout" && error instanceof ConnectionVerificationError && error.stage ? { stage: error.stage } : {}),
          } });
        }
      }
      case "list": return this.snapshot();
      case "saveCustomProvider": {
        const { providerId, baseUrl } = command.input;
        const builtin = providerId && BUILTIN_API_PROVIDERS[providerId];
        if (!builtin) {
          if (!this.options.saveCustom) throw new Error("Custom provider protocols are not available in the OMP auth adapter yet");
          await this.options.saveCustom(command.input);
          return this.snapshot();
        }
        if (baseUrl.replace(/\/$/, "") !== builtin.defaultBaseUrl.replace(/\/$/, "")) {
          throw new Error("This provider endpoint cannot be changed through the built-in API Key entry");
        }
        let credential = command.input.apiKey;
        try {
          if (credential) await this.options.credentials.set(providerId, credential);
          else if (!await this.options.credentials.get(providerId)) throw new Error("Enter an API Key before saving");
          const models = new Map((command.input.models ?? []).map(model => [model.id, model]));
          for (const model of command.input.imageModels ?? []) {
            if (!models.has(model.id)) models.set(model.id, model);
          }
          if (models.size) await this.options.saveCatalog?.(providerId, [...models.values()], command.input.model ?? null);
          return this.snapshot();
        } finally { credential = undefined; }
      }
      case "logout":
      case "deleteCustomProvider": {
        if(command.action === "logout" && await this.usesOAuth(command.providerId)) {
          await this.options.oauth!.execute(command);await this.options.removeCatalog?.(command.providerId);return this.snapshot();
        }
        if (!BUILTIN_API_PROVIDERS[command.providerId]) {
          if (command.action === "logout" || !this.options.removeCustom) throw new Error("OAuth or custom provider deletion is not available in the OMP auth adapter yet");
          await this.options.removeCustom(command.providerId);
          return this.snapshot();
        }
        await this.options.credentials.delete(command.providerId);
        await this.options.removeCatalog?.(command.providerId);
        return this.snapshot();
      }
      case "cancel": if(this.options.oauth)await this.options.oauth.execute(command);return this.snapshot();
      case "refreshProviderModels": {
        const builtin = BUILTIN_API_PROVIDERS[command.providerId];
        let models: AvailableModel[];
        if(await this.usesOAuth(command.providerId)) {
          models=await this.options.oauth!.refreshModels(command.providerId);
        } else if (builtin && this.options.fetchOpenAiModels) {
          let credential = await this.options.credentials.get(command.providerId);
          if (!credential) throw new Error("请先在模型设置中保存此服务商的 API Key。");
          try { models = await this.options.fetchOpenAiModels(builtin.defaultBaseUrl, credential, builtin.api); }
          finally { credential = undefined; }
        } else {
          if (!this.options.refreshCustomModels) throw new Error("该供应商的模型刷新尚未接通。");
          models = await this.options.refreshCustomModels(command.providerId);
        }
        const previous = await this.options.getCatalog?.(command.providerId);
        const selectedModel = previous?.selectedModel && models.some(model => model.id === previous.selectedModel) ? previous.selectedModel : null;
        await this.options.saveCatalog?.(command.providerId, models, selectedModel, false);
        return this.snapshot();
      }
      case "fetchAvailableModels": {
        const providerId = command.input.providerId;
        const builtin = providerId && BUILTIN_API_PROVIDERS[providerId];
        if (!builtin) {
          if (!this.options.fetchCustomModels) throw new Error("Model catalog lookup is unavailable for this custom provider");
          const availableModels = await this.options.fetchCustomModels(command.input);
          return authSnapshotSchema.parse({ ...(await this.snapshot()), availableModels });
        }
        if (!this.options.fetchOpenAiModels) {
          throw new Error("Model catalog lookup is unavailable for this provider in the OMP adapter yet");
        }
        if (command.input.baseUrl.replace(/\/$/, "") !== builtin.defaultBaseUrl.replace(/\/$/, "")) {
          throw new Error("The model catalog endpoint does not match the selected provider");
        }
        let credential = command.input.apiKey || await this.options.credentials.get(providerId);
        if (!credential) throw new Error("Enter an API Key to fetch models");
        try {
          const availableModels = await this.options.fetchOpenAiModels(builtin.defaultBaseUrl, credential, builtin.api);
          return authSnapshotSchema.parse({ ...(await this.snapshot()), availableModels });
        } finally { credential = undefined; }
      }
      case "login": {
        if (command.type === "oauth" &&
            (Object.hasOwn(BUILTIN_API_PROVIDERS, command.providerId) || command.providerId === "openai-codex"))
          throw new Error("此服务商仅支持 API Key，请在模型设置中配置。");
        if (command.type !== "oauth" || !Object.hasOwn(OAUTH_PROVIDERS, command.providerId))
          throw new Error("OAuth provider is unavailable");
        if(this.options.oauth){await this.options.oauth.execute(command);return this.snapshot();}
        if (command.oauthMethod === "device_code") throw new Error("Device code OAuth is not connected to the host credential vault yet");
        throw new Error("Browser OAuth is not connected to the host credential vault yet");
      }
      default:
        throw new Error("Auth action is not available in the OMP desktop bridge yet");
    }
  }

  private async snapshot(): Promise<AuthSnapshot> {
    return readAuthSnapshot(this.options);
  }
  private async usesOAuth(providerId:string):Promise<boolean> {
    return Object.hasOwn(OAUTH_PROVIDERS, providerId) &&
      ((await this.options.oauth?.snapshot())?.providers.some(row=>row.providerId===providerId && row.credentialType === "oauth")??false);
  }
}
