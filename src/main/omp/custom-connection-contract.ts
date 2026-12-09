import type { CredentialStore } from "../credential-store.js";
import type { AvailableModel, CustomProviderInput } from "../../shared/auth-types.js";
import type { OmpCustomConnection, OmpCustomConnectionStatus } from "../../shared/omp-connections.js";
import type { CustomOpenAiCompatibleStore } from "./custom-openai-compatible-store.js";
import type { OpenAiCompatibleCatalogClient } from "./openai-compatible-catalog.js";

type ClipboardReader = () => string | Promise<string>;

export interface CustomOpenAiCompatibleServiceOptions {
  store: CustomOpenAiCompatibleStore;
  credentialStore: Pick<CredentialStore, "delete" | "get" | "listProviders" | "set">;
  catalogClient: OpenAiCompatibleCatalogClient;
}

export interface CustomOpenAiCompatibleConnectionService {
  resolveChatModelDefinition?(
    providerId: string,
    modelId: string,
  ): Promise<import("./chat-runtime.js").ChatModelDefinition>;
  imageModelSelector?(providerId: string, modelId: string): Promise<string | undefined>;
  saveFromOriginalUi(
    input: CustomProviderInput,
  ): Promise<OmpCustomConnectionStatus>;
  fetchFromOriginalUi(input: CustomProviderInput): Promise<AvailableModel[]>;
  setImageModel?(
    providerId: string,
    modelId: string | null,
  ): Promise<OmpCustomConnectionStatus>;
  createFromClipboard(
    raw: unknown,
    readClipboard: ClipboardReader,
  ): Promise<OmpCustomConnectionStatus>;
  refresh(rawProviderId: unknown): Promise<OmpCustomConnectionStatus>;
  replaceFromClipboard(
    rawProviderId: unknown,
    raw: unknown,
    readClipboard: ClipboardReader,
  ): Promise<OmpCustomConnectionStatus>;
  rename(
    rawProviderId: unknown,
    rawLabel: unknown,
  ): Promise<OmpCustomConnectionStatus>;
  remove(rawProviderId: unknown): Promise<void>;
  listPublic(): Promise<OmpCustomConnectionStatus[]>;
  listMetadata?(): Promise<OmpCustomConnection[]>;
  resolveForSession(
    rawProviderId: unknown,
    rawModelId: unknown,
  ): Promise<{ credentialStoreKey: string; environmentName: string }>;
}


export class CustomOpenAiCompatibleServiceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CustomOpenAiCompatibleServiceError";
  }
}

