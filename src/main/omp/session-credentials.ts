import { CredentialStoreError, type CredentialStore } from "../credential-store.js";
import {
  BOS_OFFICIAL_PROVIDER,
  ompModelSelectionSchema,
  type OmpModelSelection,
  type OmpProvider,
  type OmpSavedModelSelection,
} from "../../shared/omp-connections.js";
import { CustomOpenAiCompatibleServiceError, type CustomOpenAiCompatibleConnectionService } from "./custom-connection-contract.js";
import { MissingCustomModelError } from "./custom-openai-compatible-store.js";
import { modelUnavailableReply } from "../../shared/model-unavailable-reply.js";
import { UserFacingError } from "../../shared/user-error.js";

type CredentialOptions = {
  credentialStore: Pick<CredentialStore, "get">;
  hasOAuthCredential?: (provider: string) => Promise<boolean>;
  getCustomConnectionService?: () => Promise<Pick<CustomOpenAiCompatibleConnectionService, "resolveForSession">>;
};

const PROVIDER_ENV: Record<OmpProvider, string> = {
  openai: "OPENAI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  google: "GEMINI_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
};

export function isBuiltInProvider(
  provider: OmpModelSelection["provider"],
): provider is OmpProvider {
  return Object.hasOwn(PROVIDER_ENV, provider);
}

export function requireSavedSessionModel(selection: OmpSavedModelSelection): OmpModelSelection {
  const parsed = ompModelSelectionSchema.safeParse(selection);
  if (!parsed.success) throw new Error("原模型在当前版本不可用，请重新选择。");
  return parsed.data;
}

/** Resolve one selected model's credential environment without changing session state. */
export async function resolveSessionCredentials(
  selection: OmpModelSelection,
  options: CredentialOptions,
): Promise<Record<string, string>> {
  if (selection.provider === BOS_OFFICIAL_PROVIDER) throw new Error("请为此会话重新选择已配置的模型。");
  if (await options.hasOAuthCredential?.(selection.provider)) return {};
  if (selection.provider === "openai-codex")
    throw new Error("原 Codex 账号连接已停用。请在模型设置中配置 OpenAI API Key，并重新选择模型。");
  if (selection.provider === "xai-oauth")
    throw new Error("请先通过原认证设置完成账户授权。");
  if (isBuiltInProvider(selection.provider)) {
    const credential = await options.credentialStore.get(
      selection.provider,
    );
    if (!credential)
      throw new Error("请先在模型连接中保存所选供应商的 API Key。");
    return { [PROVIDER_ENV[selection.provider]]: credential };
  }
  if (!options.getCustomConnectionService) {
    throw new Error("所选第三方模型连接已删除或模型不再可用，请重新选择。");
  }
  let resolution: { credentialStoreKey: string; environmentName: string };
  try {
    resolution = await (
      await options.getCustomConnectionService()
    ).resolveForSession(selection.provider, selection.modelId);
  } catch (error) {
    if (error instanceof MissingCustomModelError)
      throw new UserFacingError({ kind: "unavailable", outcome: "not_started",
        code: "model_unavailable", reason: modelUnavailableReply }, error);
    if (error instanceof CustomOpenAiCompatibleServiceError || error instanceof CredentialStoreError) throw error;
    throw new Error("无法读取第三方模型连接，请检查本地凭据文件。", { cause: error });
  }
  if (
    resolution.credentialStoreKey !== `custom.${selection.provider}` ||
    !/^BOSAGENT_OMP_CUSTOM_[A-F0-9_]+$/.test(resolution.environmentName)
  ) {
    throw new Error("所选第三方模型连接无效，请重新保存后再试。");
  }
  let credential: string | undefined;
  try {
    credential = await options.credentialStore.get(
      resolution.credentialStoreKey,
    );
  } catch (error) {
    if (error instanceof CredentialStoreError) throw error;
    throw new Error(
      "无法读取所选第三方模型连接的 API Key，请检查本地凭据文件。",
    );
  }
  if (!credential)
    throw new Error(
      "所选第三方模型连接没有可用的 API Key，请重新保存后再试。",
    );
  return { [resolution.environmentName]: credential };
}
