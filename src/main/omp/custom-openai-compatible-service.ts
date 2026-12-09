import { isImageGeneratorModel, currentModelImageSelector } from "../../shared/image-model.js";
import { AsyncSerialQueue } from "../async-serial-queue.js";
import type {
  AvailableModel,
  CustomProviderInput,
} from "../../shared/auth-types.js";
import {
  ompCustomConnectionCreateRequestSchema,
  ompCustomConnectionProviderRequestSchema,
  ompCustomConnectionRenameRequestSchema,
  ompCustomConnectionReplaceRequestSchema,
  ompCustomProviderIdSchema,
  type OmpCustomConnection,
  type OmpCustomConnectionCreateRequest,
  type OmpCustomConnectionStatus,
} from "../../shared/omp-connections.js";
import {
  customOpenAiCompatibleCredentialStoreKey,
  MissingCustomModelError,
  normalizeOpenAiCompatibleBaseUrl,
  type StoredCustomOpenAiCompatibleConnection,
} from "./custom-openai-compatible-store.js";
import {
  OpenAiCompatibleCatalogError,
} from "./openai-compatible-catalog.js";

type ClipboardReader = () => string | Promise<string>;

import { fetchConnectionCatalog, fetchCustomCatalog, statusFor } from "./custom-connection-reads.js";
import { CustomOpenAiCompatibleServiceError } from "./custom-connection-contract.js";
export { CustomOpenAiCompatibleServiceError } from "./custom-connection-contract.js";

export type { CustomOpenAiCompatibleConnectionService, CustomOpenAiCompatibleServiceOptions } from "./custom-connection-contract.js";
import type { CustomOpenAiCompatibleConnectionService, CustomOpenAiCompatibleServiceOptions } from "./custom-connection-contract.js";

export class CustomOpenAiCompatibleService
  implements CustomOpenAiCompatibleConnectionService
{
  private readonly mutations = new AsyncSerialQueue();

  constructor(private readonly options: CustomOpenAiCompatibleServiceOptions) {}

  async resolveChatModelDefinition(
    providerId: string,
    modelId: string,
  ): Promise<import("./chat-runtime.js").ChatModelDefinition> {
    await this.waitForMutations();
    const connection = await this.options.store.requireModel(
      providerId,
      modelId,
    );
    return {
      providerId: connection.providerId,
      baseUrl: connection.baseUrl,
      api: connection.api,
      environmentName: connection.environmentName,
      models: connection.models.filter((m) => m.id === modelId),
    };
  }

  async imageModelSelector(providerId: string, modelId: string): Promise<string | undefined> {
    await this.waitForMutations();
    if (!ompCustomProviderIdSchema.safeParse(providerId).success) return undefined;
    const connection = await this.options.store.requireModel(providerId, modelId);
    return connection.api === "anthropic-messages"
      ? undefined
      : currentModelImageSelector(providerId, modelId);
  }

  async fetchFromOriginalUi(
    input: CustomProviderInput,
  ): Promise<AvailableModel[]> {
    return fetchCustomCatalog(this.options, input, this.normalizeBaseUrl(input.baseUrl));
  }

  async saveFromOriginalUi(
    input: CustomProviderInput,
  ): Promise<OmpCustomConnectionStatus> {
    const api = input.api ?? "openai-completions";
    if (
      input.apiKey &&
      (input.apiKey.length > 8192 || /[\s\u0000]/u.test(input.apiKey))
    )
      throw new CustomOpenAiCompatibleServiceError(
        "请在原 API Key 输入框填写有效的单行密钥。",
      );
    const baseUrl = this.normalizeBaseUrl(input.baseUrl);
    const sourceModels = input.models?.length
      ? input.models
      : input.model
        ? [{ id: input.model, name: input.model }]
        : [];
    const imageModels = [
      ...(input.imageModels ?? []),
      ...sourceModels.filter((model) => isImageGeneratorModel(model.id)),
    ].map((model) => ({ id: model.id, name: model.name }));
    const models = sourceModels;
    if (
      !models.length ||
      (input.model && !models.some((item) => item.id === input.model))
    )
      throw new CustomOpenAiCompatibleServiceError("请选择有效的模型。");
    if (input.providerId) {
      const providerId = ompCustomProviderIdSchema.parse(input.providerId);
      return this.serialize(async () => {
        const current = (await this.options.store.list()).find(
          (item) => item.providerId === providerId,
        );
        if (!current)
          throw new CustomOpenAiCompatibleServiceError(
            "所选第三方模型连接已删除，请重新添加。",
          );
        const key = customOpenAiCompatibleCredentialStoreKey(providerId);
        let previousCredential = await this.options.credentialStore.get(key);
        if (!input.apiKey && !previousCredential)
          throw new CustomOpenAiCompatibleServiceError(
            "请在原 API Key 输入框填写有效的单行密钥。",
          );
        const updated = await this.options.store.replaceEndpoint(providerId, {
          label: input.label ?? current.label,
          baseUrl,
          api,
          models,
          imageModels,
        });
        try {
          if (input.apiKey)
            await this.options.credentialStore.set(key, input.apiKey);
          return statusFor(updated, true);
        } catch {
          await this.options.store
            .replaceEndpoint(providerId, {
              label: current.label,
              baseUrl: current.baseUrl,
              api: current.api,
              models: current.models,
              imageModels: current.imageModels,
              imageModel: current.imageModel ?? null,
            })
            .catch(() => undefined);
          if (previousCredential)
            await this.options.credentialStore
              .set(key, previousCredential)
              .catch(() => undefined);
          throw new CustomOpenAiCompatibleServiceError(
            "第三方模型连接保存失败，请检查本地凭据文件后重试。",
          );
        } finally {
          previousCredential = undefined;
        }
      });
    }
    if (!input.apiKey)
      throw new CustomOpenAiCompatibleServiceError(
        "请在原 API Key 输入框填写有效的单行密钥。",
      );
    return this.serialize(async () => {
      let credential = input.apiKey!;
      let created: StoredCustomOpenAiCompatibleConnection | undefined;
      try {
        created = await this.options.store.create({
          label: input.label ?? new URL(baseUrl).hostname,
          baseUrl,
          api,
          models,
          ...(imageModels.length ? { imageModels } : {}),
        });
        try {
          await this.options.credentialStore.set(
            created.credentialStoreKey,
            credential,
          );
        } catch {
          await this.options.store
            .remove(created.providerId)
            .catch(() => undefined);
          throw new CustomOpenAiCompatibleServiceError(
            "第三方模型连接保存失败，请检查本地凭据文件后重试。",
          );
        }
        return statusFor(created, true);
      } catch (error) {
        throw this.safeError(
          error,
          "无法保存第三方模型连接，请检查配置后重试。",
        );
      } finally {
        credential = "";
      }
    });
  }

  async setImageModel(
    providerId: string,
    modelId: string | null,
  ): Promise<OmpCustomConnectionStatus> {
    const parsedProviderId = ompCustomProviderIdSchema.parse(providerId);
    return this.serialize(async () => {
      const connection = (await this.options.store.list()).find(
        (item) => item.providerId === parsedProviderId,
      );
      if (!connection)
        throw new CustomOpenAiCompatibleServiceError(
          "所选第三方模型连接已删除，请重新添加。",
        );
      const model =
        modelId === null
          ? null
          : (() => {
              const match = connection.imageModels?.find(
                (item) => item.id === modelId,
              );
              if (!match)
                throw new CustomOpenAiCompatibleServiceError(
                  "出图模型不在当前连接的可出图目录中。",
                );
              return match;
            })();
      const updated = await this.options.store.setImageModel(
        parsedProviderId,
        model,
      );
      return statusFor(updated, true);
    });
  }

  async createFromClipboard(
    raw: unknown,
    readClipboard: ClipboardReader,
  ): Promise<OmpCustomConnectionStatus> {
    const request = this.parseCreateRequest(raw);
    const baseUrl = this.normalizeBaseUrl(request.baseUrl);
    return this.serialize(async () => {
      let credential = await this.readClipboardCredential(readClipboard);
      let created: StoredCustomOpenAiCompatibleConnection | undefined;
      try {
        const models = await this.options.catalogClient.fetchModels({
          baseUrl,
          apiKey: credential,
        });
        created = await this.options.store.create({
          label: request.label,
          baseUrl,
          models,
        });
        try {
          await this.options.credentialStore.set(
            created.credentialStoreKey,
            credential,
          );
        } catch {
          await this.options.store
            .remove(created.providerId)
            .catch(() => undefined);
          throw new CustomOpenAiCompatibleServiceError(
            "第三方模型连接保存失败，请检查本地凭据文件后重试。",
          );
        }
        return statusFor(created, true);
      } catch (error) {
        throw this.safeError(
          error,
          "无法保存第三方模型连接，请检查配置后重试。",
        );
      } finally {
        credential = "";
      }
    });
  }

  async refresh(rawProviderId: unknown): Promise<OmpCustomConnectionStatus> {
    const providerId = this.parseProviderId(rawProviderId);
    return this.serialize(async () => {
      const connection = await this.findConnection(providerId);
      let credential = await this.readStoredCredential(providerId);
      try {
        const models = await fetchConnectionCatalog(this.options, {
          baseUrl: connection.baseUrl,
          apiKey: credential,
          api: connection.api,
        });
        const updated = await this.options.store.replaceCatalog(
          providerId,
          models,
        );
        return statusFor(updated, true);
      } catch (error) {
        throw this.safeError(error, "无法刷新模型目录，请检查配置后重试。");
      } finally {
        credential = "";
      }
    });
  }

  async replaceFromClipboard(
    rawProviderId: unknown,
    raw: unknown,
    readClipboard: ClipboardReader,
  ): Promise<OmpCustomConnectionStatus> {
    const providerId = this.parseProviderId(rawProviderId);
    const request = ompCustomConnectionReplaceRequestSchema.safeParse({
      ...(raw !== null && typeof raw === "object" && !Array.isArray(raw)
        ? raw
        : {}),
      providerId,
    });
    if (!request.success)
      throw new CustomOpenAiCompatibleServiceError("第三方模型连接请求无效。");
    const baseUrl = this.normalizeBaseUrl(request.data.baseUrl);
    return this.serialize(async () => {
      const current = await this.findConnection(providerId);
      let credential = await this.readClipboardCredential(readClipboard);
      try {
        const models = await this.options.catalogClient.fetchModels({
          baseUrl,
          apiKey: credential,
        });
        let updated: StoredCustomOpenAiCompatibleConnection;
        try {
          updated = await this.options.store.replaceEndpoint(providerId, {
            baseUrl,
            models,
          });
        } catch (error) {
          throw this.safeError(
            error,
            "无法更新第三方模型连接，请检查配置后重试。",
          );
        }
        try {
          await this.options.credentialStore.set(
            updated.credentialStoreKey,
            credential,
          );
        } catch {
          await this.options.store
            .replaceEndpoint(providerId, {
              baseUrl: current.baseUrl,
              models: current.models,
            })
            .catch(() => undefined);
          throw new CustomOpenAiCompatibleServiceError(
            "第三方模型连接保存失败，请检查本地凭据文件后重试。",
          );
        }
        return statusFor(updated, true);
      } catch (error) {
        throw this.safeError(
          error,
          "无法更新第三方模型连接，请检查配置后重试。",
        );
      } finally {
        credential = "";
      }
    });
  }

  async rename(
    rawProviderId: unknown,
    rawLabel: unknown,
  ): Promise<OmpCustomConnectionStatus> {
    const providerId = this.parseProviderId(rawProviderId);
    const request = ompCustomConnectionRenameRequestSchema.safeParse({
      providerId,
      label: rawLabel,
    });
    if (!request.success)
      throw new CustomOpenAiCompatibleServiceError("第三方模型连接请求无效。");
    return this.serialize(async () => {
      try {
        const updated = await this.options.store.rename(
          providerId,
          request.data.label,
        );
        return statusFor(updated, await this.isConfigured(providerId));
      } catch (error) {
        throw this.safeError(error, "无法重命名第三方模型连接，请重试。");
      }
    });
  }

  async remove(rawProviderId: unknown): Promise<void> {
    const providerId = this.parseProviderId(rawProviderId);
    return this.serialize(async () => {
      await this.findConnection(providerId);
      const credentialStoreKey =
        customOpenAiCompatibleCredentialStoreKey(providerId);
      let previousCredential: string | undefined;
      try {
        previousCredential =
          await this.options.credentialStore.get(credentialStoreKey);
        await this.options.credentialStore.delete(credentialStoreKey);
        try {
          await this.options.store.remove(providerId);
        } catch {
          if (previousCredential)
            await this.options.credentialStore
              .set(credentialStoreKey, previousCredential)
              .catch(() => undefined);
          throw new CustomOpenAiCompatibleServiceError(
            "无法移除第三方模型连接，请重试。",
          );
        }
      } catch (error) {
        throw this.safeError(error, "无法移除第三方模型连接，请重试。");
      } finally {
        previousCredential = undefined;
      }
    });
  }

  async listMetadata(): Promise<OmpCustomConnection[]> {
    await this.waitForMutations();
    return this.options.store.list();
  }

  async listPublic(): Promise<OmpCustomConnectionStatus[]> {
    await this.waitForMutations();
    try {
      const [connections, savedProviders] = await Promise.all([
        this.options.store.list(),
        this.options.credentialStore.listProviders(),
      ]);
      const saved = new Set(savedProviders);
      return connections.map((connection) =>
        statusFor(
          connection,
          saved.has(
            customOpenAiCompatibleCredentialStoreKey(connection.providerId),
          ),
        ),
      );
    } catch {
      throw new CustomOpenAiCompatibleServiceError(
        "无法读取第三方模型连接，请检查本地凭据文件。",
      );
    }
  }

  async resolveForSession(
    rawProviderId: unknown,
    rawModelId: unknown,
  ): Promise<{ credentialStoreKey: string; environmentName: string }> {
    await this.waitForMutations();
    try {
      const connection = await this.options.store.requireModel(
        this.parseProviderId(rawProviderId),
        typeof rawModelId === "string" ? rawModelId : "",
      );
      if (!await this.options.credentialStore.get(connection.credentialStoreKey))
        throw new CustomOpenAiCompatibleServiceError("所选第三方模型连接没有可用的 API Key，请重新保存后再试。");
      return {
        credentialStoreKey: connection.credentialStoreKey,
        environmentName: connection.environmentName,
      };
    } catch (error) {
      if (error instanceof CustomOpenAiCompatibleServiceError || error instanceof MissingCustomModelError) throw error;
      throw new CustomOpenAiCompatibleServiceError(
        "无法读取第三方模型连接，请检查本地凭据文件。",
      );
    }
  }

  private parseCreateRequest(raw: unknown): OmpCustomConnectionCreateRequest {
    const parsed = ompCustomConnectionCreateRequestSchema.safeParse(raw);
    if (!parsed.success)
      throw new CustomOpenAiCompatibleServiceError("第三方模型连接请求无效。");
    return parsed.data;
  }

  private parseProviderId(raw: unknown): string {
    const parsed = ompCustomConnectionProviderRequestSchema.safeParse({
      providerId: raw,
    });
    if (!parsed.success)
      throw new CustomOpenAiCompatibleServiceError("第三方模型连接请求无效。");
    return parsed.data.providerId;
  }

  private normalizeBaseUrl(raw: string): string {
    try {
      return normalizeOpenAiCompatibleBaseUrl(raw);
    } catch {
      throw new CustomOpenAiCompatibleServiceError(
        "服务地址必须是无嵌入凭据的有效 HTTP(S) URL。",
      );
    }
  }

  private async findConnection(
    providerId: string,
  ): Promise<OmpCustomConnection> {
    const connection = (await this.options.store.list()).find(
      (item) => item.providerId === providerId,
    );
    if (!connection)
      throw new CustomOpenAiCompatibleServiceError(
        "所选第三方模型连接已删除或模型不再可用，请重新选择。",
      );
    return connection;
  }

  private async readClipboardCredential(
    readClipboard: ClipboardReader,
  ): Promise<string> {
    let credential: unknown;
    try {
      credential = await readClipboard();
    } catch {
      throw new CustomOpenAiCompatibleServiceError(
        "无法读取剪贴板，请重新复制 API Key。",
      );
    }
    if (
      typeof credential !== "string" ||
      !credential ||
      credential.length > 8192 ||
      /[\s\u0000]/u.test(credential)
    ) {
      throw new CustomOpenAiCompatibleServiceError(
        "剪贴板中没有有效的单行 API Key，请重新复制后再试。",
      );
    }
    return credential;
  }

  private async readStoredCredential(providerId: string): Promise<string> {
    let credential: string | undefined;
    try {
      credential = await this.options.credentialStore.get(
        customOpenAiCompatibleCredentialStoreKey(providerId),
      );
    } catch {
      throw new CustomOpenAiCompatibleServiceError(
        "无法读取第三方模型连接，请检查本地凭据文件。",
      );
    }
    if (!credential)
      throw new CustomOpenAiCompatibleServiceError(
        "所选第三方模型连接没有可用的 API Key，请重新保存后再试。",
      );
    return credential;
  }

  private async isConfigured(providerId: string): Promise<boolean> {
    let credential: string | undefined;
    try {
      credential = await this.options.credentialStore.get(
        customOpenAiCompatibleCredentialStoreKey(providerId),
      );
      return Boolean(credential);
    } finally {
      credential = undefined;
    }
  }

  private async waitForMutations(): Promise<void> {
    await this.mutations.drain();
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    return this.mutations.run(operation);
  }

  private safeError(error: unknown, fallback: string): Error {
    if (
      error instanceof OpenAiCompatibleCatalogError ||
      error instanceof CustomOpenAiCompatibleServiceError
    )
      return error;
    return new CustomOpenAiCompatibleServiceError(fallback);
  }
}
