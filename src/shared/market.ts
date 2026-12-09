import { z } from "zod";
import { expertIdSchema } from "./experts";

/**
 * SkillHub 专家市场协议（方案见 docs/expert-market-skillhub-plan.md）。
 * 网络请求只在 main 进程发出；本文件是三方共享的纯 schema 与常量。
 */

export const DEFAULT_MARKET_HOST = "https://api.skillhub.cn";
export const MARKET_HOST_ENV = "BOSAGENT_SKILLHUB_HOST";

export const MARKET_BROWSE_CACHE_MS = 60_000;
export const MARKET_BROWSE_PAGE_SIZE = 100;
export const MARKET_BROWSE_TIMEOUT_MS = 20_000;
export const MARKET_DOWNLOAD_TIMEOUT_MS = 60_000;

/** zip 防爆限制（方案 §5：≤64MB、≤2000 条目、压缩比 ≤100）。 */
export const MARKET_ZIP_MAX_BYTES = 64 * 1024 * 1024;
export const MARKET_ZIP_MAX_ENTRIES = 2000;
export const MARKET_ZIP_MAX_RATIO = 100;

/** 市场专家强制只读工具白名单；安装时覆盖包内任何声明。 */
export const MARKET_TOOL_ALLOWLIST = ["read", "ls", "find", "grep"] as const;

export const MARKET_MAX_SKILLS = 12;
export const MARKET_MAX_QUICK_PROMPTS = 8;

/** octop 实测的 14 个场景枚举（tab 顺序固定）。 */
export const MARKET_SCENES = [
  "ecommerce",
  "finance",
  "content-creation",
  "lifestyle",
  "marketing",
  "mysticism",
  "academic",
  "legal",
  "tech",
  "education",
  "healthcare",
  "hr",
  "media",
  "design",
] as const;

export const marketSceneSchema = z.enum(MARKET_SCENES);
export type MarketScene = (typeof MARKET_SCENES)[number];

/** 场景显示名在字典 locales（market.sceneLabels）；这里只保留图标映射。 */
/** 图标名对应 renderer 的 EXPERT_ICONS 映射；未知名回退 sparkles。 */
export const MARKET_SCENE_ICONS: Record<MarketScene, string> = {
  ecommerce: "briefcase",
  finance: "landmark",
  "content-creation": "pen",
  lifestyle: "heart",
  marketing: "target",
  mysticism: "sparkles",
  academic: "book",
  legal: "shield",
  tech: "code",
  education: "graduation",
  healthcare: "medical",
  hr: "list",
  media: "news",
  design: "palette",
};

export const MARKET_SCENE_COLORS: Record<MarketScene, string> = {
  ecommerce: "#ea580c",
  finance: "#0284c7",
  "content-creation": "#8b5cf6",
  lifestyle: "#f43f5e",
  marketing: "#d946ef",
  mysticism: "#6366f1",
  academic: "#0d9488",
  legal: "#475569",
  tech: "#2563eb",
  education: "#ca8a04",
  healthcare: "#16a34a",
  hr: "#db2777",
  media: "#dc2626",
  design: "#9333ea",
};

const MARKET_SCENE_SET: ReadonlySet<string> = new Set(MARKET_SCENES);
export function isMarketScene(value: string): value is MarketScene {
  return MARKET_SCENE_SET.has(value);
}

export const marketSlugSchema = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[a-z0-9][a-z0-9-]*$/, "slug 只能包含小写字母、数字和中划线。");

/** SkillHub 上游 skillset 条目（列表/详情共用；未知字段直接剥掉）。 */
export const skillhubSkillsetSchema = z.object({
  id: z.number().int().nonnegative().default(0),
  slug: z.string().min(1).max(160),
  displayName: z.string().max(400).default(""),
  displayNameEn: z.string().max(400).default(""),
  summary: z.string().max(8000).default(""),
  scene: z.string().max(60).default(""),
  subScene: z.string().max(120).default(""),
  iconUrl: z.string().max(2000).default(""),
  published: z.number().int().nonnegative().default(0),
  skillSlugs: z.array(z.string().min(1).max(160)).max(300).default([]),
  skillCount: z.number().int().nonnegative().default(0),
  createdAt: z.number().int().nonnegative().default(0),
  updatedAt: z.number().int().nonnegative().default(0),
});

export const skillhubListResponseSchema = z.object({
  skillSets: z
    .array(skillhubSkillsetSchema)
    .max(MARKET_BROWSE_PAGE_SIZE + 50)
    .default([]),
  total: z.number().int().nonnegative().default(0),
});

/** skillset 下载包内的 manifest.json。 */
export const skillhubManifestSchema = z.object({
  manifestVersion: z.string().max(20).default("1"),
  type: z.string().max(40).default(""),
  slug: z.string().min(1).max(160),
  displayName: z.string().max(400).default(""),
  summary: z.string().max(8000).default(""),
  scene: z.string().max(60).default(""),
  subScene: z.string().max(120).default(""),
  skillSlugs: z.array(z.string().min(1).max(160)).max(300).default([]),
  skills: z
    .array(
      z.object({
        slug: z.string().min(1).max(160),
        displayName: z.string().max(400).default(""),
        summary: z.string().max(8000).default(""),
      }),
    )
    .max(300)
    .default([]),
  files: z
    .array(
      z.object({
        path: z.string().min(1).max(500),
        sha256: z.string().max(128).default(""),
        size: z.number().int().nonnegative().default(0),
      }),
    )
    .max(100)
    .default([]),
});
export type SkillhubManifest = z.infer<typeof skillhubManifestSchema>;

/** 单个子 skill 下载包内的 skill.json（可选元数据）。 */
export const skillhubSkillMetaSchema = z.object({
  name: z.string().max(200).default(""),
  displayName: z.string().max(200).default(""),
  summary: z.string().max(8000).default(""),
  description: z.string().max(8000).default(""),
});

export const skillhubSkillMetaFileSchema = z.object({
  slug: z.string().min(1).max(160),
});

/** 渲染层看到的市场条目：无正文，只有目录信息。 */
export const marketItemSchema = z
  .object({
    slug: z.string().min(1).max(160),
    displayName: z.string().min(1).max(200),
    summary: z.string().max(4000).default(""),
    scene: marketSceneSchema,
    subScene: z.string().max(120).default(""),
    iconUrl: z.string().max(2000).default(""),
    skillSlugs: z.array(z.string().min(1).max(160)).max(300).default([]),
    skillCount: z.number().int().nonnegative().default(0),
    updatedAt: z.number().int().nonnegative().default(0),
  })
  .strict();
export type MarketItem = z.infer<typeof marketItemSchema>;

/** 已安装的市场专家登记（agent/market-state.json）。 */
export const marketInstalledSchema = z
  .object({
    slug: z.string().min(1).max(160),
    expertId: expertIdSchema,
    installedAt: z.string().datetime(),
    skillsetUpdatedAt: z.number().int().nonnegative(),
  })
  .strict();
export type MarketInstalled = z.infer<typeof marketInstalledSchema>;

export const marketStateFileSchema = z
  .object({
    version: z.literal(1),
    installed: z.array(marketInstalledSchema).max(80).default([]),
  })
  .strict();
export type MarketStateFile = z.infer<typeof marketStateFileSchema>;

/** 市场操作返回给渲染层的目录快照。 */
export const marketCatalogSchema = z
  .object({
    host: z.string().max(200),
    scene: marketSceneSchema.nullable(),
    items: z.array(marketItemSchema),
    total: z.number().int().nonnegative().default(0),
    installed: z.array(marketInstalledSchema).default([]),
    notice: z.string().max(2000).default(""),
    fromCache: z.boolean().default(false),
  })
  .strict();
export type MarketCatalog = z.infer<typeof marketCatalogSchema>;

/** 浏览动作内部结果。 */
export interface MarketBrowseResult {
  items: MarketItem[];
  total: number;
  fromCache: boolean;
}

/** 子 skill 下载包解析结果（只取内联所需的文本）。 */
export interface MarketSkillPackage {
  slug: string;
  name: string;
  description: string;
  content: string;
}
