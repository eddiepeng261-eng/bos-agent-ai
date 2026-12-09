import type { OmpCatalogModel, OmpCustomConnection } from "../../shared/omp-connections.js";

/** Identity alone cannot verify a relay's output limit, even for a known model id. */
export function customOmpModelDefinition(model: OmpCatalogModel, api: OmpCustomConnection["api"]) {
  const google = api === "google-generative-ai";
  return {
    id: model.id,
    name: model.name,
    ...(google && model.tokenLimits?.contextWindow ? { contextWindow: model.tokenLimits.contextWindow } : {}),
    ...(google && model.tokenLimits?.maxOutputTokens ? { maxTokens: model.tokenLimits.maxOutputTokens } : {}),
    ...(google ? { omitMaxOutputTokens: !model.tokenLimits?.maxOutputTokens }
      : api === "openai-completions" || api === "openai-responses" ? { omitMaxOutputTokens: true } : {}),
  };
}
