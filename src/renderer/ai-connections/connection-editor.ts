import type { AuthProvider, AuthApi } from "../../shared/auth-types";
import { AUTH_APIS } from "../../shared/auth-types";
import { isImageGeneratorModel } from "../../shared/image-model";
import {
  OFFICIAL_PROVIDERS,
  MORE_OFFICIAL_PROVIDERS,
  RELAY_PRESETS,
} from "../../shared/provider-presets";
import type { ConnectAiTab } from "../onboarding/onboarding-types";

/** Classify persisted metadata only; credentials never enter renderer state. */
export function connectionEditorSeed(
  provider?: AuthProvider,
  selectedModel?: string,
) {
  const normalize = (url: string) => url.replace(/\/+$/, "");
  const official = [...OFFICIAL_PROVIDERS, ...MORE_OFFICIAL_PROVIDERS].find(
    (item) =>
      provider &&
      (provider.providerId === item.id ||
        (provider.providerId === "xai-oauth" && item.id === "grok") ||
        (provider.baseUrl &&
          normalize(provider.baseUrl) === normalize(item.defaultBaseUrl) &&
          provider.api === item.api)),
  );
  const relay =
    provider &&
    RELAY_PRESETS.find(
      (item) =>
        provider.baseUrl &&
        item.baseUrl &&
        normalize(item.baseUrl) === normalize(provider.baseUrl) &&
        item.api === provider.api,
    );
  const models = (provider?.models ?? []).filter(model => !isImageGeneratorModel(model.id));
  const imageModels = new Map((provider?.imageModels ?? []).map(model => [model.id, model]));
  for (const model of provider?.models ?? []) {
    if (isImageGeneratorModel(model.id)) imageModels.set(model.id, model);
  }
  return {
    label:
      provider?.name ??
      (() => {
        try {
          return new URL(provider?.baseUrl ?? RELAY_PRESETS[0].baseUrl).hostname;
        } catch {
          return "";
        }
      })(),
    tab: (provider && !official ? "relay" : "official") as ConnectAiTab,
    officialId: official?.id,
    relayId: provider ? (relay?.id ?? "custom") : RELAY_PRESETS[0].id,
    baseUrl: provider?.baseUrl ?? RELAY_PRESETS[0].baseUrl,
    api: (AUTH_APIS.includes(provider?.api as AuthApi)
      ? provider!.api
      : RELAY_PRESETS[0].api) as AuthApi,
    model:
      selectedModel &&
      models.some((item) => item.id === selectedModel)
        ? selectedModel
        : (models[0]?.id ?? ""),
    models,
    imageModels: [...imageModels.values()],
  };
}

export function savedConnections(providers: readonly AuthProvider[]) {
  return providers.filter(
    (item) =>
      item.custom ||
      item.credentialType ||
      item.status === "configured" ||
      (item.status === "unavailable" && item.models.length > 0) ||
      item.status === "needs_reauth",
  );
}
