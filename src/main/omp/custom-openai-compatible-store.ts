import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { writeAtomicFileAsync } from "../../infrastructure/atomic-file.js";
import { AsyncSerialQueue } from "../async-serial-queue.js";
import { z } from "zod";
import {
  ompCatalogModelSchema,
  ompCustomBaseUrlSchema,
  ompCustomConnectionLabelSchema,
  ompCustomConnectionSchema,
  ompCustomProviderIdSchema,
  ompModelIdSchema,
  type OmpCatalogModel,
  type OmpCustomConnection,
  type OmpCustomProviderId,
} from "../../shared/omp-connections.js";
import { isImageGeneratorModel, preferImageModel } from "../../shared/image-model.js";
import type { OmpDataPaths } from "./data-paths.js";
import { customOmpModelDefinition } from "./custom-model-definition.js";
export { customOmpModelDefinition } from "./custom-model-definition.js";

const registryVersion = 1;
const maxCustomConnections = 50;
const maxCatalogModels = 500;

const privateConnectionSchema = ompCustomConnectionSchema.extend({
  credentialStoreKey: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/),
  environmentName: z.string().regex(/^BOSAGENT_OMP_CUSTOM_[A-F0-9_]+$/).max(128),
}).strict();
const registrySchema = z.object({
  version: z.literal(registryVersion),
  connections: z.array(privateConnectionSchema).max(maxCustomConnections),
}).strict();

export interface StoredCustomOpenAiCompatibleConnection extends OmpCustomConnection {
  credentialStoreKey: string;
  environmentName: string;
}

export interface CreateCustomOpenAiCompatibleConnectionInput {
  label: string;
  baseUrl: string;
  api?: OmpCustomConnection["api"];
  models: OmpCatalogModel[];
  imageModels?: OmpCatalogModel[];
  imageModel?: OmpCatalogModel;
}

export interface ReplaceCustomOpenAiCompatibleEndpointInput {
  label?: string;
  baseUrl: string;
  api?: OmpCustomConnection["api"];
  models: OmpCatalogModel[];
  /** Omitted keeps the current catalog. */
  imageModels?: OmpCatalogModel[];
  /** `null` clears a saved image model. Omitted keeps the current one. */
  imageModel?: OmpCatalogModel | null;
}

/** OMP classifies an image-only `/models` row as `openai-images` from this discovery block. */
export const customOpenAiModelsDiscovery = {
  type: "openai-models-list" as const,
  injectV1: false as const,
};

function imageCatalog(models: readonly OmpCatalogModel[]): OmpCatalogModel[] {
  const seen = new Set<string>();
  const imageModels: OmpCatalogModel[] = [];
  for (const model of models) {
    const parsed = ompCatalogModelSchema.parse(model);
    if (!isImageGeneratorModel(parsed.id) || seen.has(parsed.id)) continue;
    seen.add(parsed.id);
    imageModels.push({ id: parsed.id, name: parsed.name });
  }
  return imageModels;
}

function acceptedImageModel(model: OmpCatalogModel): OmpCatalogModel {
  const parsed = ompCatalogModelSchema.parse(model);
  if (!isImageGeneratorModel(parsed.id)) throw new Error("Image model is not an image generator");
  return parsed;
}

function retainedImageModel(
  selection: OmpCatalogModel | undefined,
  catalog: readonly OmpCatalogModel[],
): OmpCatalogModel | undefined {
  if (!selection) return undefined;
  return catalog.some((model) => model.id === selection.id) ? selection : undefined;
}

/** Keep a valid selection, otherwise pick the first catalog image model. */
function defaultImageModel(
  selection: OmpCatalogModel | undefined,
  catalog: readonly OmpCatalogModel[],
  baseUrl: string,
): OmpCatalogModel | undefined {
  return preferImageModel(
    retainedImageModel(selection, catalog),
    catalog,
    baseUrl,
  );
}

export function normalizeOpenAiCompatibleBaseUrl(value: unknown): string {
  const raw = ompCustomBaseUrlSchema.parse(value);
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("Custom OpenAI Compatible Base URL is invalid");
  }
  if (!["http:", "https:"].includes(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password) {
    throw new Error("Custom model Base URL must be an HTTP(S) URL without embedded credentials");
  }
  const pathname = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${pathname}${parsed.search}${parsed.hash}`;
}

export function customOpenAiCompatibleCredentialStoreKey(providerId: OmpCustomProviderId): string {
  return `custom.${providerId}`;
}

function environmentNameFor(providerId: OmpCustomProviderId): string {
  const uuid = providerId.slice("bosagent-custom-".length).replaceAll("-", "_").toUpperCase();
  return `BOSAGENT_OMP_CUSTOM_${uuid}`;
}

function normalizeModels(value: unknown, images: readonly OmpCatalogModel[] = []): OmpCatalogModel[] {
  const parsed = z.array(ompCatalogModelSchema).max(maxCatalogModels).parse(value);
  const seen = new Set<string>();
  const models: OmpCatalogModel[] = [];
  for (const model of [...parsed, ...images]) {
    if (seen.has(model.id)) continue;
    seen.add(model.id);
    models.push({ ...model, ...(model.tokenLimits ? { tokenLimits: { ...model.tokenLimits } } : {}) });
  }
  if (models.length === 0) throw new Error("Custom OpenAI Compatible model catalog is empty");
  if (models.length > maxCatalogModels) throw new Error("Custom OpenAI Compatible model catalog is too large");
  return models;
}

function sameModels(left: readonly OmpCatalogModel[], right: readonly OmpCatalogModel[]): boolean {
  return left.length === right.length && left.every((model, index) => model.id === right[index]?.id && model.name === right[index]?.name
    && model.tokenLimits?.contextWindow === right[index]?.tokenLimits?.contextWindow
    && model.tokenLimits?.maxOutputTokens === right[index]?.tokenLimits?.maxOutputTokens);
}

function publicConnection(connection: StoredCustomOpenAiCompatibleConnection): OmpCustomConnection {
  return {
    providerId: connection.providerId,
    label: connection.label,
    baseUrl: connection.baseUrl,
    api: connection.api,
    models: connection.models.map(model => ({ ...model, ...(model.tokenLimits ? { tokenLimits: { ...model.tokenLimits } } : {}) })),
    ...(connection.imageModels?.length
      ? {
          imageModels: connection.imageModels.map((model) => ({
            id: model.id,
            name: model.name,
          })),
        }
      : {}),
    ...(connection.imageModel
      ? { imageModel: { id: connection.imageModel.id, name: connection.imageModel.name } }
      : {}),
  };
}

function copyPrivateConnection(connection: StoredCustomOpenAiCompatibleConnection): StoredCustomOpenAiCompatibleConnection {
  return { ...publicConnection(connection), credentialStoreKey: connection.credentialStoreKey, environmentName: connection.environmentName };
}

export class MissingCustomModelError extends Error {}

export class CustomOpenAiCompatibleStore {
  private initialized = false;
  private connections: StoredCustomOpenAiCompatibleConnection[] = [];
  private readonly queue = new AsyncSerialQueue();

  constructor(readonly paths: Pick<OmpDataPaths, "customOpenAiCompatibleConnectionsPath" | "ompModelsConfigPath">) {
    if (!isAbsolute(paths.customOpenAiCompatibleConnectionsPath) || !isAbsolute(paths.ompModelsConfigPath)) {
      throw new Error("Custom OpenAI Compatible paths must be absolute");
    }
  }

  async initialize(): Promise<void> {
    return this.serialize(async () => {
      const connections = await this.readRegistry();
      await this.writeRegistry(connections);
      await this.writeModelsConfig(connections);
      this.connections = connections;
      this.initialized = true;
    });
  }

  async list(): Promise<OmpCustomConnection[]> {
    await this.ensureInitialized();
    return this.connections.map(publicConnection);
  }

  async create(input: CreateCustomOpenAiCompatibleConnectionInput): Promise<StoredCustomOpenAiCompatibleConnection> {
    await this.ensureInitialized();
    return this.serialize(async () => {
      const label = ompCustomConnectionLabelSchema.parse(input.label);
      const baseUrl = normalizeOpenAiCompatibleBaseUrl(input.baseUrl);
      const imageModels = imageCatalog([
        ...(input.imageModels ?? []),
        ...input.models.filter((model) => isImageGeneratorModel(model.id)),
      ]);
      const models = normalizeModels(input.models, imageModels);
      const imageModel = defaultImageModel(
        input.imageModel ? acceptedImageModel(input.imageModel) : undefined,
        imageModels,
        baseUrl,
      );
      let providerId = `bosagent-custom-${randomUUID()}` as OmpCustomProviderId;
      while (this.connections.some(connection => connection.providerId === providerId)) {
        providerId = `bosagent-custom-${randomUUID()}` as OmpCustomProviderId;
      }
      const connection: StoredCustomOpenAiCompatibleConnection = {
        providerId,
        label,
        baseUrl,
        api: input.api ?? "openai-completions",
        models,
        ...(imageModels.length ? { imageModels } : {}),
        ...(imageModel ? { imageModel } : {}),
        credentialStoreKey: customOpenAiCompatibleCredentialStoreKey(providerId),
        environmentName: environmentNameFor(providerId),
      };
      await this.commit([...this.connections, connection]);
      return copyPrivateConnection(connection);
    });
  }

  async replaceCatalog(providerId: string, models: OmpCatalogModel[]): Promise<StoredCustomOpenAiCompatibleConnection> {
    await this.ensureInitialized();
    return this.serialize(async () => {
      const connection = this.requireConnection(providerId);
      const imageModels = imageCatalog(models);
      const imageModel = defaultImageModel(
        connection.imageModel,
        imageModels,
        connection.baseUrl,
      );
      const updated: StoredCustomOpenAiCompatibleConnection = {
        ...connection,
        models: normalizeModels(models),
        ...(imageModels.length ? { imageModels } : {}),
        ...(imageModel ? { imageModel } : {}),
      };
      if (!imageModels.length) delete updated.imageModels;
      if (!imageModel) delete updated.imageModel;
      await this.commit(this.connections.map(item => item.providerId === updated.providerId ? updated : item));
      return copyPrivateConnection(updated);
    });
  }

  async replaceEndpoint(providerId: string, input: ReplaceCustomOpenAiCompatibleEndpointInput): Promise<StoredCustomOpenAiCompatibleConnection> {
    await this.ensureInitialized();
    return this.serialize(async () => {
      const connection = this.requireConnection(providerId);
      const baseUrl = normalizeOpenAiCompatibleBaseUrl(input.baseUrl);
      const previousImages = baseUrl === connection.baseUrl ? connection.imageModels : undefined;
      const imageModels = imageCatalog([...(input.imageModels ?? previousImages ?? []), ...input.models]);
      const requestedImageModel = input.imageModel === undefined
        ? connection.imageModel
        : input.imageModel === null
          ? undefined
          : acceptedImageModel(input.imageModel);
      const imageModel =
        input.imageModel === null
          ? undefined
          : defaultImageModel(requestedImageModel, imageModels, baseUrl);
      const updated: StoredCustomOpenAiCompatibleConnection = {
        ...connection,
        ...(input.label !== undefined
          ? { label: ompCustomConnectionLabelSchema.parse(input.label) }
          : {}),
        baseUrl,
        api: input.api ?? connection.api,
        models: normalizeModels(input.models, imageModels),
        ...(imageModels.length ? { imageModels } : {}),
        ...(imageModel ? { imageModel } : {}),
      };
      if (!imageModels.length) delete updated.imageModels;
      if (!imageModel) delete updated.imageModel;
      await this.commit(this.connections.map(item => item.providerId === updated.providerId ? updated : item));
      return copyPrivateConnection(updated);
    });
  }

  async setImageModel(
    providerId: string,
    model: OmpCatalogModel | null,
  ): Promise<StoredCustomOpenAiCompatibleConnection> {
    await this.ensureInitialized();
    return this.serialize(async () => {
      const connection = this.requireConnection(providerId);
      const catalog = connection.imageModels ?? [];
      const imageModel = model === null
        ? undefined
        : retainedImageModel(acceptedImageModel(model), catalog);
      if (model !== null && !imageModel) {
        throw new Error("Image model is not in the saved image catalog");
      }
      const updated: StoredCustomOpenAiCompatibleConnection = {
        ...connection,
        ...(imageModel ? { imageModel } : {}),
      };
      if (!imageModel) delete updated.imageModel;
      await this.commit(
        this.connections.map((item) =>
          item.providerId === updated.providerId ? updated : item,
        ),
      );
      return copyPrivateConnection(updated);
    });
  }

  async rename(providerId: string, label: string): Promise<StoredCustomOpenAiCompatibleConnection> {
    await this.ensureInitialized();
    return this.serialize(async () => {
      const connection = this.requireConnection(providerId);
      const updated = { ...connection, label: ompCustomConnectionLabelSchema.parse(label) };
      await this.commit(this.connections.map(item => item.providerId === updated.providerId ? updated : item));
      return copyPrivateConnection(updated);
    });
  }

  async remove(providerId: string): Promise<void> {
    await this.ensureInitialized();
    return this.serialize(async () => {
      const connection = this.requireConnection(providerId);
      await this.commit(this.connections.filter(item => item.providerId !== connection.providerId));
    });
  }

  async requireModel(providerId: string, modelId: string): Promise<StoredCustomOpenAiCompatibleConnection> {
    await this.ensureInitialized();
    const connection = this.requireConnection(providerId);
    const normalizedModelId = ompModelIdSchema.parse(modelId);
    if (!connection.models.some(model => model.id === normalizedModelId)) {
      throw new MissingCustomModelError("Custom OpenAI Compatible model is not in the saved catalog");
    }
    return copyPrivateConnection(connection);
  }

  private async ensureInitialized(): Promise<void> {
    if (!this.initialized) await this.initialize();
  }

  private requireConnection(providerId: string): StoredCustomOpenAiCompatibleConnection {
    const parsedProviderId = ompCustomProviderIdSchema.safeParse(providerId);
    if (!parsedProviderId.success) throw new Error("Custom OpenAI Compatible provider id is invalid");
    const connection = this.connections.find(item => item.providerId === parsedProviderId.data);
    if (!connection) throw new MissingCustomModelError("Custom OpenAI Compatible connection was not found");
    return connection;
  }

  private async readRegistry(): Promise<StoredCustomOpenAiCompatibleConnection[]> {
    let text: string;
    try {
      text = await readFile(this.paths.customOpenAiCompatibleConnectionsPath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      throw new Error("Custom OpenAI Compatible registry is malformed");
    }
    const parsed = registrySchema.safeParse(value);
    if (!parsed.success) throw new Error("Custom OpenAI Compatible registry is invalid");
    if (new Set(parsed.data.connections.map(connection => connection.providerId)).size !== parsed.data.connections.length) {
      throw new Error("Custom OpenAI Compatible registry contains duplicate provider ids");
    }
    return parsed.data.connections.map(connection => this.validateStoredConnection(connection));
  }

  private validateStoredConnection(connection: StoredCustomOpenAiCompatibleConnection): StoredCustomOpenAiCompatibleConnection {
    const baseUrl = normalizeOpenAiCompatibleBaseUrl(connection.baseUrl);
    const models = normalizeModels(connection.models);
    const imageModels = connection.imageModels
      ? imageCatalog(connection.imageModels)
      : connection.imageModel
        ? imageCatalog([connection.imageModel])
        : [];
    const imageModel = connection.imageModel
      ? preferImageModel(
          retainedImageModel(connection.imageModel, imageModels),
          imageModels,
          baseUrl,
        )
      : undefined;
    if (
      baseUrl !== connection.baseUrl ||
      !sameModels(models, connection.models) ||
      connection.credentialStoreKey !== customOpenAiCompatibleCredentialStoreKey(connection.providerId) ||
      connection.environmentName !== environmentNameFor(connection.providerId)
    ) {
      throw new Error("Custom OpenAI Compatible registry is invalid");
    }
    const next: StoredCustomOpenAiCompatibleConnection = { ...connection, models: normalizeModels(models, imageModels) };
    if (imageModels.length) next.imageModels = imageModels;
    else delete next.imageModels;
    if (imageModel) next.imageModel = imageModel;
    else delete next.imageModel;
    return copyPrivateConnection(next);
  }

  private async commit(nextConnections: StoredCustomOpenAiCompatibleConnection[]): Promise<void> {
    const previousConnections = this.connections;
    try {
      await this.writeRegistry(nextConnections);
      await this.writeModelsConfig(nextConnections);
      this.connections = nextConnections.map(copyPrivateConnection);
    } catch (error) {
      await this.writeRegistry(previousConnections).catch(() => undefined);
      await this.writeModelsConfig(previousConnections).catch(() => undefined);
      throw error;
    }
  }

  private async writeRegistry(connections: StoredCustomOpenAiCompatibleConnection[]): Promise<void> {
    await writeAtomically(
      this.paths.customOpenAiCompatibleConnectionsPath,
      `${JSON.stringify({ version: registryVersion, connections }, null, 2)}\n`,
    );
  }

  private async writeModelsConfig(connections: StoredCustomOpenAiCompatibleConnection[]): Promise<void> {
    const providers = Object.fromEntries(connections.map(connection => {
      return [connection.providerId, {
        baseUrl: connection.baseUrl,
        apiKey: connection.environmentName,
        api: connection.api,
        discovery: customOpenAiModelsDiscovery,
        models: connection.models.map((model) => customOmpModelDefinition(model, connection.api)),
      }];
    }));
    await writeAtomically(this.paths.ompModelsConfigPath, `${JSON.stringify({ providers }, null, 2)}\n`);
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    return this.queue.run(operation);
  }
}

async function writeAtomically(path: string, contents: string): Promise<void> {
  await writeAtomicFileAsync(path, contents, { encoding: "utf8" });
}
