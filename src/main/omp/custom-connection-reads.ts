import type { AvailableModel, CustomProviderInput } from "../../shared/auth-types.js";
import { ompCustomProviderIdSchema, type OmpCustomConnection, type OmpCustomConnectionStatus } from "../../shared/omp-connections.js";
import { customOpenAiCompatibleCredentialStoreKey } from "./custom-openai-compatible-store.js";
import { CustomOpenAiCompatibleServiceError, type CustomOpenAiCompatibleServiceOptions } from "./custom-connection-contract.js";

/** Relay catalogs can use OpenAI discovery independently of their generation protocol. */
export function fetchConnectionCatalog(
  options: CustomOpenAiCompatibleServiceOptions,
  input: { baseUrl: string; apiKey: string; api?: CustomProviderInput["api"] },
): Promise<AvailableModel[]> {
  if (input.api !== "google-generative-ai") return options.catalogClient.fetchModels(input);
  const url = new URL(input.baseUrl);
  const path = url.pathname.replace(/\/+$/, "").replace(/\/(?:v1beta|v1)$/, "");
  url.pathname = `${path}/v1`;
  return options.catalogClient.fetchModels({ ...input, baseUrl: url.toString(), api: "openai-completions" });
}

/** Read-side catalog access keeps the secret local and publishes only model metadata. */
export async function fetchCustomCatalog(options: CustomOpenAiCompatibleServiceOptions, input: CustomProviderInput, baseUrl: string): Promise<AvailableModel[]> {
    let credential = input.apiKey;
    let api = input.api;
    if (input.providerId) {
      const providerId = ompCustomProviderIdSchema.parse(input.providerId);
      const current = (await options.store.list()).find(
        (item) => item.providerId === providerId,
      );
      if (!current)
        throw new CustomOpenAiCompatibleServiceError(
          "所选第三方模型连接已删除，请重新添加。",
        );
      api ??= current.api;
      credential ||= await options.credentialStore.get(
        customOpenAiCompatibleCredentialStoreKey(providerId),
      );
    }
    if (!credential)
      throw new CustomOpenAiCompatibleServiceError(
        "请在原 API Key 输入框填写有效的单行密钥。",
      );
    try {
      return await fetchConnectionCatalog(options, {
        baseUrl,
        apiKey: credential,
        api,
      });
    } finally {
      credential = undefined;
    }
}

export function statusFor(
  connection: OmpCustomConnection,
  configured: boolean,
): OmpCustomConnectionStatus {
  return {
    providerId: connection.providerId,
    label: connection.label,
    baseUrl: connection.baseUrl,
    api: connection.api,
    models: connection.models.map((model) => ({
      id: model.id,
      name: model.name,
      ...(model.tokenLimits ? { tokenLimits: { ...model.tokenLimits } } : {}),
    })),
    ...(connection.imageModels?.length
      ? {
          imageModels: connection.imageModels.map((model) => ({
            id: model.id,
            name: model.name,
          })),
        }
      : {}),
    ...(connection.imageModel
      ? {
          imageModel: {
            id: connection.imageModel.id,
            name: connection.imageModel.name,
          },
        }
      : {}),
    configured,
  };
}
