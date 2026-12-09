import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { configSchema, type AppConfig } from "../../shared/model-config";
import { ompCatalogModelSchema } from "../../shared/omp-connections";
import type { OmpDataPaths } from "./data-paths";
import type { DesktopState } from "./desktop-state";
import type { CapabilityRequest, ModelCapability } from "./model-capabilities";

/** Catalog hydration may publish a new revision while capabilities are loading. */
export async function readModelConfig(paths: OmpDataPaths, readState: () => Promise<DesktopState>, configuredProviders: string[], capabilities?: (models: CapabilityRequest[]) => Promise<ModelCapability[]>): Promise<AppConfig> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const state = await readState();
    const config = await projectModelConfig(paths, state, configuredProviders, capabilities);
    if ((await readState()).configRevision === state.configRevision) return config;
  }
  throw new Error("模型配置已变化，请重新打开模型选择器。");
}

export async function restoreSavedImageModels(paths: OmpDataPaths) {
  const connections = await customConnectionProjection(paths);
  return (state: DesktopState): DesktopState => {
    let authCatalogs = state.authCatalogs;
    for (const [id, connection] of connections) {
      const catalog = authCatalogs[id];
      if (!catalog) continue;
      const known = new Set(catalog.models.map(model => model.id));
      const models = [...catalog.models];
      for (const image of connection.imageModels) {
        if (models.length >= 500) break;
        if (known.has(image.id)) continue;
        known.add(image.id);
        models.push(image);
      }
      if (models.length !== catalog.models.length) {
        authCatalogs = { ...authCatalogs, [id]: { ...catalog, models } };
      }
    }
    return authCatalogs === state.authCatalogs ? state : { ...state, authCatalogs, configRevision: randomUUID() };
  };
}

export async function projectModelConfig(paths: OmpDataPaths, state: DesktopState, configuredProviders: string[], capabilities?: (models: CapabilityRequest[]) => Promise<ModelCapability[]>): Promise<AppConfig> {
    const credentials = new Set(
      configuredProviders.map((id) =>
        id.startsWith("custom.") ? id.slice("custom.".length) : id,
      ),
    );
    const provider =
      state.selectedProvider && credentials.has(state.selectedProvider)
        ? state.selectedProvider
        : "";
    const catalog = provider ? state.authCatalogs[provider] : undefined;
    // Custom connections keep their user-facing label only in the registry;
    // builtin provider names resolve in the renderer catalog instead.
    const customConnections = await customConnectionProjection(paths);
    const imageModels = [...customConnections.values()]
      .filter((connection) => credentials.has(connection.providerId))
      .flatMap((connection) =>
        connection.imageModels.map((model) => ({
          provider: connection.providerId,
          id: model.id,
          name: model.name,
          ...(connection.label ? { providerLabel: connection.label } : {}),
        })),
      );
    const selectedImage = provider
      ? customConnections.get(provider)?.imageModel
      : undefined;
    const models = Object.entries(state.authCatalogs)
        .filter(([id]) => credentials.has(id))
        .flatMap(([id, value]) => {
          const label = customConnections.get(id)?.label;
          return value.models.map((model) => ({
            provider: id,
            id: model.id,
            name: model.name,
            reasoning: false,
            capabilities: model.capabilities,
            ...(label ? { providerLabel: label } : {}),
          }));
        });
    const unknown = models.filter(model => !model.capabilities);
    const requests = unknown.map(({ provider, id }) => {
      const custom = customConnections.get(provider);
      return { provider, id, ...(custom?.api && custom.baseUrl ? { custom: { api: custom.api, baseUrl: custom.baseUrl } } : {}) };
    });
    const accountRequests = requests.filter(model => model.provider === "openai-codex");
    const staticRequests = requests.filter(model => model.provider !== "openai-codex");
    const [accountCapabilities, staticCapabilities] = await Promise.all([
      capabilities && accountRequests.length ? capabilities(accountRequests).catch(() => []) : [],
      capabilities && staticRequests.length ? capabilities(staticRequests) : [],
    ]);
    const fallback = new Map([...accountCapabilities, ...staticCapabilities].map(model => [JSON.stringify([model.provider, model.id]), model]));
    const accountCapabilitiesMissing = accountRequests.some(model => !fallback.has(JSON.stringify([model.provider, model.id])));
    return configSchema.parse({
      provider,
      model: catalog?.selectedModel ?? "",
      thinking: state.runtimeSettings.thinking,
      thinkingBySession: state.sessionThinking,
      tools: (state.currentSessionId ? state.sessionPermissions[state.currentSessionId]?.tools : undefined) ?? state.localTools,
      compaction: state.runtimeSettings.compaction,
      retry: state.runtimeSettings.retry,
      revision: state.configRevision,
      localExecutionAccepted: (state.currentSessionId ? state.sessionPermissions[state.currentSessionId]?.localExecutionAccepted : undefined) ?? state.localExecutionAccepted,
      models: models.map(({ capabilities, ...model }) => ({ ...model,
        ...(capabilities ?? fallback.get(JSON.stringify([model.provider, model.id])) ??
          (model.provider === "openai-codex" ? { thinkingLevels: [] } : {})),
      })),
      imageModels,
      imageModel:
        selectedImage && provider
          ? { provider, id: selectedImage.id }
          : null,
      credentials: [...credentials],
      reauth: [],
      settingsText: "",
      modelsText: "",
      error: accountCapabilitiesMissing ? "Codex 模型目录缺少思考强度信息，请在模型设置中刷新目录。" : null,
    });
  }

  /** Provider id → label and image catalog for saved custom connections. */
async function customConnectionProjection(paths: OmpDataPaths): Promise<
    Map<
      string,
      {
        providerId: string;
        label: string;
        api?: string;
        baseUrl?: string;
        imageModels: { id: string; name: string }[];
        imageModel?: { id: string; name: string };
      }
    >
  > {
    try {
      const registry = z
        .object({
          connections: z
            .array(
              z
                .object({
                  providerId: z.string(),
                  label: z.string(),
                  api: z.string().optional(),
                  baseUrl: z.string().optional(),
                  imageModels: z
                    .array(ompCatalogModelSchema)
                    .optional(),
                  imageModel: z
                    .object(ompCatalogModelSchema.shape)
                    .optional(),
                })
                .passthrough(),
            )
            .max(50),
        })
        .parse(
          JSON.parse(
            await readFile(
              paths.customOpenAiCompatibleConnectionsPath,
              "utf8",
            ),
          ),
        );
      return new Map(
        registry.connections.map((connection) => {
          const imageModels =
            connection.imageModels ??
            (connection.imageModel ? [connection.imageModel] : []);
          return [
            connection.providerId,
            {
              providerId: connection.providerId,
              label: connection.label,
              api: connection.api,
              baseUrl: connection.baseUrl,
              imageModels,
              ...(connection.imageModel
                ? { imageModel: connection.imageModel }
                : {}),
            },
          ];
        }),
      );
    } catch {
      return new Map();
    }
  }
