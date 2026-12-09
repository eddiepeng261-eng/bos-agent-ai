import { z } from "zod";
import { AUTH_APIS } from "./auth-types.js";
/**
 * 候选模型条目定义
 */
export const presetModelItemSchema = z.object({
  id: z.string().trim().min(1),
  name: z.string().trim().min(1),
});
export type PresetModelItem = z.infer<typeof presetModelItemSchema>;

/**
 * 官方三大服务商定义与配置规范
 */
export const officialProviderSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  brand: z.string().min(1),
  defaultBaseUrl: z.string().min(1),
  api: z.enum(AUTH_APIS),
  supportedMethods: z.array(z.enum(["oauth", "api_key"])).min(1),
  defaultModel: z.string().min(1),
  apiKeyPlaceholder: z.string(),
  helpUrl: z.string().optional(),
  icon: z.string(),
});
export type OfficialProviderItem = z.infer<typeof officialProviderSchema>;

/**
 * 中转与第三方服务商预设模板规范
 */
export const relayPresetSchema = z.object({
  /** 唯一标识，如 'deepseek' | 'zhipu' | 'kimi' | 'openrouter' | 'siliconflow' | 'custom' */
  id: z.string().min(1),
  /** 用户友好的显示名称 */
  name: z.string().min(1),
  /** 预置 Base URL (custom 允许为空) */
  baseUrl: z.string(),
  /** 协议类型，兼容代理默认为 openai-completions */
  api: z.enum(AUTH_APIS),
  /** API Key 占位提示 */
  apiKeyPlaceholder: z.string(),
  /** 官网或管理后台链接 */
  websiteUrl: z.string().optional(),
  /** 图标键名 */
  icon: z.string(),
});
export type RelayPreset = z.infer<typeof relayPresetSchema>;

/**
 * 官方服务商静态预设列表
 */
export const OFFICIAL_PROVIDERS: readonly OfficialProviderItem[] = [
  {
    id: "anthropic",
    name: "Anthropic",
    brand: "Claude",
    defaultBaseUrl: "https://api.anthropic.com",
    api: "anthropic-messages",
    supportedMethods: ["api_key"],
    defaultModel: "claude-sonnet-4-6",
    apiKeyPlaceholder: "sk-ant-api03-...",
    helpUrl: "https://console.anthropic.com/settings/keys",
    icon: "claude",
  },
  {
    id: "openai",
    name: "OpenAI",
    brand: "GPT",
    defaultBaseUrl: "https://api.openai.com/v1",
    api: "openai-responses",
    supportedMethods: ["api_key"],
    defaultModel: "gpt-4o",
    apiKeyPlaceholder: "sk-proj-...",
    helpUrl: "https://platform.openai.com/api-keys",
    icon: "openai",
  },
  {
    id: "grok",
    name: "xAI",
    brand: "Grok",
    defaultBaseUrl: "https://api.x.ai/v1",
    api: "openai-completions",
    supportedMethods: ["oauth", "api_key"],
    defaultModel: "grok-4.6",
    apiKeyPlaceholder: "xai-...",
    helpUrl: "https://console.x.ai",
    icon: "grok",
  },
  {
    id: "google",
    name: "Google",
    brand: "Gemini",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    api: "google-generative-ai",
    supportedMethods: ["api_key"],
    defaultModel: "gemini-3.8-flash",
    apiKeyPlaceholder: "AIzaSy...",
    helpUrl: "https://aistudio.google.com/app/apikey",
    icon: "gemini",
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    brand: "DeepSeek",
    defaultBaseUrl: "https://api.deepseek.com",
    api: "openai-completions",
    supportedMethods: ["api_key"],
    defaultModel: "deepseek-chat",
    apiKeyPlaceholder: "sk-...",
    helpUrl: "https://platform.deepseek.com/api_keys",
    icon: "deepseek",
  },
  {
    id: "zhipu",
    name: "Zhipu AI",
    brand: "GLM",
    defaultBaseUrl: "https://open.bigmodel.cn/api/paas/v4",
    api: "openai-completions",
    supportedMethods: ["api_key"],
    defaultModel: "glm-5.3-flash",
    apiKeyPlaceholder: "sk-...",
    helpUrl: "https://open.bigmodel.cn",
    icon: "zhipu",
  },
] as const;

/**
 * 更多官方直连服务商 (基于支持列表)
 */
export const MORE_OFFICIAL_PROVIDERS: readonly OfficialProviderItem[] = [
  {
    id: "xiaomi",
    name: "Xiaomi",
    brand: "Xiaomi MiMo",
    defaultBaseUrl: "https://api.xiaomimimo.com/v1",
    api: "openai-completions",
    supportedMethods: ["api_key"],
    defaultModel: "mimo-v2.5",
    apiKeyPlaceholder: "sk-... / tp-...",
    helpUrl: "https://platform.xiaomimimo.com",
    icon: "xiaomi",
  },
  {
    id: "moonshot",
    name: "Moonshot AI",
    brand: "Moonshot (Kimi)",
    defaultBaseUrl: "https://api.moonshot.cn/v1",
    api: "openai-completions",
    supportedMethods: ["api_key"],
    defaultModel: "kimi-k2.7-code",
    apiKeyPlaceholder: "sk-...",
    helpUrl: "https://platform.moonshot.cn/console/api-keys",
    icon: "kimi",
  },
  {
    id: "qwen",
    name: "Alibaba Cloud",
    brand: "Qwen (通义千问)",
    defaultBaseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    api: "openai-completions",
    supportedMethods: ["api_key"],
    defaultModel: "qwen3.7-plus",
    apiKeyPlaceholder: "sk-...",
    helpUrl: "https://bailian.console.aliyun.com",
    icon: "qwen",
  },
  {
    id: "minimax",
    name: "MiniMax",
    brand: "MiniMax",
    defaultBaseUrl: "https://api.minimax.chat/v1",
    api: "openai-completions",
    supportedMethods: ["api_key"],
    defaultModel: "MiniMax-M3",
    apiKeyPlaceholder: "sk-...",
    helpUrl: "https://platform.minimaxi.com",
    icon: "minimax",
  },
  {
    id: "mistral",
    name: "Mistral AI",
    brand: "Mistral",
    defaultBaseUrl: "https://api.mistral.ai/v1",
    api: "openai-completions",
    supportedMethods: ["api_key"],
    defaultModel: "devstral-medium-latest",
    apiKeyPlaceholder: "sk-...",
    helpUrl: "https://console.mistral.ai",
    icon: "mistral",
  },
  {
    id: "perplexity",
    name: "Perplexity",
    brand: "Perplexity",
    defaultBaseUrl: "https://api.perplexity.ai",
    api: "openai-completions",
    supportedMethods: ["api_key"],
    defaultModel: "sonar-pro",
    apiKeyPlaceholder: "pplx-...",
    helpUrl: "https://www.perplexity.ai/settings/api",
    icon: "perplexity",
  },
  {
    id: "stepfun",
    name: "StepFun",
    brand: "StepFun (阶跃星辰)",
    defaultBaseUrl: "https://api.stepfun.com/v1",
    api: "openai-completions",
    supportedMethods: ["api_key"],
    defaultModel: "step-5-preview",
    apiKeyPlaceholder: "sk-...",
    helpUrl: "https://platform.stepfun.ai",
    icon: "stepfun",
  },
  {
    id: "together",
    name: "Together AI",
    brand: "Together",
    defaultBaseUrl: "https://api.together.xyz/v1",
    api: "openai-completions",
    supportedMethods: ["api_key"],
    defaultModel: "moonshotai/Kimi-K2.7-Code",
    apiKeyPlaceholder: "sk-...",
    helpUrl: "https://api.together.xyz/settings/api-keys",
    icon: "together",
  },
  {
    id: "qianfan",
    name: "Baidu",
    brand: "千帆 (Qianfan)",
    defaultBaseUrl: "https://qianfan.baidubce.com/v2",
    api: "openai-completions",
    supportedMethods: ["api_key"],
    defaultModel: "deepseek-v3.2",
    apiKeyPlaceholder: "bce-v3/ALTAK-...",
    helpUrl: "https://console.bce.baidu.com/qianfan",
    icon: "baidu",
  },
  {
    id: "doubao",
    name: "ByteDance",
    brand: "Doubao (豆包)",
    defaultBaseUrl: "https://ark.cn-beijing.volces.com/api/v3",
    api: "openai-completions",
    supportedMethods: ["api_key"],
    defaultModel: "doubao-pro-32k",
    apiKeyPlaceholder: "sk-...",
    helpUrl: "https://console.volcengine.com/ark",
    icon: "doubao",
  },
  {
    id: "ollama",
    name: "Ollama",
    brand: "Ollama (本地/局域网)",
    defaultBaseUrl: "http://127.0.0.1:11434/v1",
    api: "openai-completions",
    supportedMethods: ["api_key"],
    defaultModel: "gpt-oss:20b",
    apiKeyPlaceholder: "ollama (可选)",
    helpUrl: "https://ollama.com",
    icon: "ollama",
  },
];

/**
 * 中转与第三方服务商常用预设列表
 */
export const RELAY_PRESETS: readonly RelayPreset[] = [
  {
    id: "openrouter",
    name: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    api: "openai-completions",
    apiKeyPlaceholder: "sk-or-v1-...",
    websiteUrl: "https://openrouter.ai/keys",
    icon: "openrouter",
  },
  {
    id: "siliconflow",
    name: "SiliconFlow",
    baseUrl: "https://api.siliconflow.cn/v1",
    api: "openai-completions",
    apiKeyPlaceholder: "sk-...",
    websiteUrl: "https://cloud.siliconflow.cn",
    icon: "siliconflow",
  },
  {
    id: "custom",
    name: "Custom Relay",
    baseUrl: "",
    api: "openai-completions",
    apiKeyPlaceholder: "sk-...",
    icon: "custom",
  },
] as const;

/**
 * 查找指定官方提供商定义
 */
export function findOfficialProvider(
  id: string,
): OfficialProviderItem | undefined {
  if (id === "kimi") return findOfficialProvider("moonshot");
  if (id === "mimo") return findOfficialProvider("xiaomi");
  if (id === "xai") return findOfficialProvider("grok");
  return (
    OFFICIAL_PROVIDERS.find((p) => p.id === id) ??
    MORE_OFFICIAL_PROVIDERS.find((p) => p.id === id)
  );
}


/**
 * 查找指定中转预设定义
 */
export function findRelayPreset(id: string): RelayPreset | undefined {
  return RELAY_PRESETS.find((p) => p.id === id);
}
