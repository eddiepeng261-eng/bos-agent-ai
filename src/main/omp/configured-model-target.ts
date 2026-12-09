import type { OmpModelSelection } from "../../shared/omp-connections";
import type { CustomOpenAiCompatibleService } from "./custom-openai-compatible-service";
import type { Target } from "./model-gateway-transport";

const builtInGatewayTargets: Record<string, Target> = {
  openai: { baseUrl: "https://api.openai.com/v1", api: "openai" },
  anthropic: { baseUrl: "https://api.anthropic.com", api: "anthropic-messages" },
  google: { baseUrl: "https://generativelanguage.googleapis.com/v1beta", api: "google-generative-ai" },
  openrouter: { baseUrl: "https://openrouter.ai/api/v1", api: "openai-completions" },
};

export async function resolveConfiguredModelTarget(
  selection: OmpModelSelection,
  getCustomService: () => Promise<Pick<CustomOpenAiCompatibleService, "resolveChatModelDefinition">>,
): Promise<Target> {
  return builtInGatewayTargets[selection.provider] ??
    (await getCustomService()).resolveChatModelDefinition(selection.provider, selection.modelId);
}
