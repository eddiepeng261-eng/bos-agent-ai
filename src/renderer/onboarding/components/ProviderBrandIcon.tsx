const PROVIDER_ICONS: Record<string, string> = {
  anthropic: "./assets/providers/anthropic.svg",
  claude: "./assets/providers/claude.svg",
  openai: "./assets/providers/openai.svg",
  "openai-codex": "./assets/providers/openai.svg",
  google: "./assets/providers/google.svg",
  gemini: "./assets/providers/gemini.svg",
  deepseek: "./assets/providers/deepseek.svg",
  qwen: "./assets/providers/qwen.svg",
  kimi: "./assets/providers/kimi.svg",
  moonshot: "./assets/providers/kimi.svg",
  zhipu: "./assets/providers/zhipu.svg",
  glm: "./assets/providers/zhipu.svg",
  grok: "./assets/providers/grok.svg",
  xai: "./assets/providers/grok.svg",
  "xai-oauth": "./assets/providers/grok.svg",
  openrouter: "./assets/providers/openrouter.svg",
  siliconflow: "./assets/providers/siliconflow.svg",
  custom: "./assets/providers/custom.svg",
  minimax: "./assets/providers/minimax.svg",
  mistral: "./assets/providers/mistral.svg",
  perplexity: "./assets/providers/perplexity.svg",
  stepfun: "./assets/providers/stepfun.svg",
  doubao: "./assets/providers/doubao.svg",
  ollama: "./assets/providers/ollama.svg",
  xiaomi: "./assets/providers/xiaomi.svg",
  mimo: "./assets/providers/xiaomi.svg",
  xiaomimimo: "./assets/providers/xiaomi.svg",
  together: "./assets/providers/together.svg",
  baidu: "./assets/providers/baidu.svg",
  qianfan: "./assets/providers/baidu.svg",
  antigravity: "./assets/providers/antigravity.svg",
};

export function ProviderBrandIcon({
  provider,
  size = 28,
  className = "",
}: {
  provider: string;
  size?: number;
  className?: string;
}) {
  const key = provider.toLowerCase().trim();
  const assetPath =
    PROVIDER_ICONS[key] ??
    Object.entries(PROVIDER_ICONS).find(([pattern]) =>
      key.includes(pattern),
    )?.[1] ??
    "./assets/providers/openai.svg";
  const monochrome = /\/(openai|grok|kimi|ollama)\.svg$/.test(assetPath);

  return (
    <img
      src={assetPath}
      width={size}
      height={size}
      style={{ width: size, height: size }}
      alt=""
      aria-hidden="true"
      className={`shrink-0 block ${monochrome ? "provider-brand-monochrome" : ""} ${className}`}
    />
  );
}
