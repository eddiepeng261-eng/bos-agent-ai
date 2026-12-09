/** Image-generator ids are kept off the chat catalog. `glm-image` matches; `glm-5.3-flash` does not. */
export function isImageGeneratorModel(id: string): boolean {
  const name = id.split("/").at(-1) ?? id;
  return /(?:image|cogview|flux|dall-e|imagen|recraft|seedream)/i.test(name);
}

/** True for DashScope / 百炼 OpenAI-compatible base URLs. */
export function isDashScopeCompatibleBaseUrl(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return (
      host === "dashscope.aliyuncs.com" ||
      host.endsWith(".dashscope.aliyuncs.com") ||
      host.endsWith(".maas.aliyuncs.com") ||
      host === "maas.qwencloudapi.com" ||
      host.endsWith(".qwencloudapi.com")
    );
  } catch {
    return false;
  }
}

/**
 * Keep a valid catalog selection, otherwise default to the first image model.
 * Transport differences are handled by the model gateway image profile, not here.
 */
export function preferImageModel(
  selection: { id: string; name: string } | undefined,
  catalog: readonly { id: string; name: string }[],
  _baseUrl: string,
): { id: string; name: string } | undefined {
  if (catalog.length === 0) return undefined;
  const retained =
    selection && catalog.some((model) => model.id === selection.id)
      ? selection
      : undefined;
  return retained ?? catalog[0];
}

export function imageModelSelector(providerId: string, modelId: string): string {
  return `${providerId}/${modelId}`;
}

/** True only when the dropdown would show this id for the current provider. */
export function hasSelectedImageModel(
  selected: { provider: string; id: string } | null | undefined,
  providerId: string,
  catalog: readonly { provider: string; id: string }[],
): boolean {
  if (!providerId || !selected?.id || selected.provider !== providerId) return false;
  return catalog.some(
    (model) => model.provider === providerId && model.id === selected.id,
  );
}

/** Heuristic for prompting the user to pick an image model before send. */
export function looksLikeImageGenerationPrompt(text: string): boolean {
  const value = text.trim();
  if (!value) return false;
  // 允许「生成4张猫的图片」这类中间夹描述的说法。
  if (/生成[\s\S]{0,24}(?:图片|图像|图)/.test(value)) return true;
  if (/画\s*(?:一|两|二|三|几|\d+)?\s*(?:张|幅)/.test(value)) return true;
  if (
    /\b(?:generate|create|draw|make)\b[\s\S]{0,48}\b(?:image|images|picture|pictures|illustration)\b/i.test(
      value,
    )
  ) {
    return true;
  }
  return /\b(?:image|picture)\s+(?:of|with)\b/i.test(value);
}

/** Separate OMP transport role, with the exact same upstream model id as the chat selection. */
export function currentModelImageSelector(provider: string, modelId: string): string | undefined {
  if (!modelId || ["anthropic", "openai-codex", "xai-oauth"].includes(provider)) return undefined;
  return `bosagent-selected-image/${modelId}`;
}
