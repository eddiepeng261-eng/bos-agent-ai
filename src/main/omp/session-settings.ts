import { randomUUID } from "node:crypto";
import { ompModelSelectionSchema } from "../../shared/omp-connections";
import type { OmpSessionIndexStore } from "./session-index";
import type { DesktopState } from "./desktop-state";

export type SessionSettingsOrigin = "desktop" | "remote";
type Owner = {
  index: Pick<OmpSessionIndexStore, "get" | "replaceModel">;
  read(): Promise<DesktopState>;
  update(change: (state: DesktopState) => DesktopState): Promise<void>;
  preview(sessionId: string): boolean;
};

/** Both entry points validate the same catalog and revision. Remote changes are
 * scoped to one session; only the desktop picker also saves a global default. */
export async function saveSessionModel(owner: Owner, sessionId: string, provider: string,
  modelId: string, revision: string, configuredProviders: string[], origin: SessionSettingsOrigin): Promise<void> {
  const selection = ompModelSelectionSchema.parse({ provider, modelId });
  const validate = (state: DesktopState) => {
    if (state.configRevision !== revision) throw new Error("Model configuration revision has changed");
    if (!configuredProviders.includes(provider) && !configuredProviders.includes(`custom.${provider}`))
      throw new Error("Selected model provider has no saved credential");
    if (!state.authCatalogs[provider]?.models.some(model => model.id === modelId))
      throw new Error("Selected model is not in the saved catalog");
    if (origin === "desktop" && state.currentSessionId !== sessionId)
      throw new Error("当前会话不能切换模型，请先打开会话或返回当前分支。");
  };
  validate(await owner.read());
  const record = await owner.index.get(sessionId);
  if (!record || record.archivedAt || owner.preview(sessionId))
    throw new Error("当前会话不能切换模型，请先打开会话或返回当前分支。");
  await owner.update(state => {
    validate(state);
    return { ...state, configRevision: randomUUID(), ...(origin === "desktop" ? {
      selectedProvider: provider,
      authCatalogs: { ...state.authCatalogs, [provider]: { ...state.authCatalogs[provider], selectedModel: modelId } },
    } : {}) };
  });
  await owner.index.replaceModel(sessionId, selection);
}
