import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";

export function registerOfficialModel(
  pi: ExtensionAPI,
  provider: string,
  modelId: string,
  baseUrl: string,
  apiKey: string,
): void {
  pi.registerProvider(provider, {
    baseUrl,
    apiKey,
    api: "openai-completions",
    models: [{
      id: modelId,
      name: modelId,
      reasoning: false,
      compat: { replayReasoningContent: false },
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 32000,
      maxTokens: 4096,
    }],
  });
}
