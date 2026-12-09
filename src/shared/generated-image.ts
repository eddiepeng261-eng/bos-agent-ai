import { z } from "zod";

export const GENERATED_IMAGE_BYTE_LIMIT = 35 * 1024 * 1024;
export const generatedImageMimeSchema = z.enum([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

export const generatedImageRefSchema = z
  .object({
    index: z.number().int().nonnegative().max(7),
    mimeType: generatedImageMimeSchema,
    bytes: z.number().int().nonnegative().max(GENERATED_IMAGE_BYTE_LIMIT),
  })
  .strict();

/** Original native identity, independent of the SDK row used to display it. */
export const generatedImageSourceSchema = z.object({
  entryId: z.string().min(1).max(200),
  index: z.number().int().min(0).max(7),
}).strict();

export const generatedImagePreviewRequestSchema = z
  .object({
    sessionId: z.string().uuid(),
    entryId: z.string().min(1).max(200),
    index: z.number().int().nonnegative().max(7),
  })
  .strict();

export const generatedImagePreviewSchema = z
  .object({
    mimeType: generatedImageMimeSchema,
    data: z
      .string()
      .min(1)
      .max(Math.ceil((GENERATED_IMAGE_BYTE_LIMIT * 4) / 3) + 4),
  })
  .strict();

export const generatedImageSaveResultSchema = z
  .object({
    saved: z.boolean(),
  })
  .strict();

export type GeneratedImageRef = z.infer<typeof generatedImageRefSchema>;
export type GeneratedImagePreviewRequest = z.infer<
  typeof generatedImagePreviewRequestSchema
>;
export type GeneratedImagePreview = z.infer<typeof generatedImagePreviewSchema>;
export type GeneratedImageSaveResult = z.infer<
  typeof generatedImageSaveResultSchema
>;
export type GeneratedImageIdentity = GeneratedImageRef & { entryId: string };

export function generatedImageFileExtension(
  mimeType: GeneratedImageRef["mimeType"],
): string {
  if (mimeType === "image/jpeg") return "jpg";
  if (mimeType === "image/webp") return "webp";
  if (mimeType === "image/gif") return "gif";
  return "png";
}

export const GENERATED_IMAGE_FAILURE_KINDS = [
  "credentials",
  "quota",
  "unsupported",
  "api-unavailable",
  "upstream-not-found",
  "not-found",
  "invalid-args",
  "model-missing",
  "reference-unsupported",
  "reference-unreadable",
  "unselected",
  "exhausted",
] as const;
export type GeneratedImageFailureKind =
  (typeof GENERATED_IMAGE_FAILURE_KINDS)[number];

const GENERATED_IMAGE_FAILURE_LOCALE_KEYS = {
  credentials: "message.generatedImageFail_credentials",
  quota: "message.generatedImageFail_quota",
  unsupported: "message.generatedImageFail_unsupported",
  "api-unavailable": "message.generatedImageFail_apiUnavailable",
  "upstream-not-found": "message.generatedImageFail_upstreamNotFound",
  "not-found": "message.generatedImageFail_notFound",
  "invalid-args": "message.generatedImageFail_invalidArgs",
  "model-missing": "message.generatedImageFail_modelMissing",
  "reference-unsupported": "message.generatedImageFail_referenceUnsupported",
  "reference-unreadable": "message.generatedImageFail_referenceUnreadable",
  unselected: "message.generatedImageFail_unselected",
  exhausted: "message.generatedImageFail_exhausted",
} as const;

/** i18n key for a classified generate_image failure. */
export function generatedImageFailureLocaleKey(
  kind: GeneratedImageFailureKind,
): (typeof GENERATED_IMAGE_FAILURE_LOCALE_KEYS)[GeneratedImageFailureKind] {
  return GENERATED_IMAGE_FAILURE_LOCALE_KEYS[kind];
}

/** Classify OMP generate_image failures for user-facing copy. */
export function classifyGeneratedImageFailure(
  text: string,
): GeneratedImageFailureKind | null {
  const value = text.trim();
  if (!value) return null;
  if (/image generation API is not integrated|生图接口尚未接入/i.test(value)) return "api-unavailable";
  if (value.includes("当前连接未确认该模型支持生图")) return "unsupported";
  if (/生图服务报告上游错误（HTTP 404）|Image service reported an upstream error \(HTTP 404\)/i.test(value)) return "upstream-not-found";
  if (/生图服务返回 HTTP 404|Image service returned HTTP 404|image request failed \(404\)/i.test(value)) return "not-found";
  // Rewritten projection text (and locale-expanded banner copy).
  if (/^出图失败：/.test(value) || /^Image generation failed:/i.test(value)) {
    if (
      /已尝试可用的出图模型|均未成功|这次没画出图|未获得具体失败原因|Every available image model failed|could not create the image/i.test(
        value,
      )
    )
      return "exhausted";
    if (/API Key|密钥|api key is missing or invalid/i.test(value))
      return "credentials";
    if (
      /额度|欠费|过于频繁|insufficient.?quota|billing|rate.?limit/i.test(value)
    )
      return "quota";
    if (/不支持生图|do not support image generation/i.test(value))
      return "unsupported";
    if (/宽高比|尺寸参数|aspect ratio or image size/i.test(value))
      return "invalid-args";
    if (/出图模型不可用|image model is unavailable/i.test(value))
      return "model-missing";
  }
  if (
    /Validation failed|Invalid args for xd:\/\/generate_image|aspect_ratio must be|image_size must be/i.test(
      value,
    )
  ) {
    return "invalid-args";
  }
  if (/Image model selector did not match/i.test(value)) return "model-missing";
  if (/当前模型不支持生成图片/.test(value)) return "unsupported";
  if (/does not accept reference images|不接受参考图/i.test(value))
    return "reference-unsupported";
  if (/参考图读取失败|reference image could not be read/i.test(value))
    return "reference-unreadable";
  // OMP reads `input` files itself; a missing or unsupported one never reaches a provider.
  if (/Image file not found|Unsupported image type|Image file too large|mime_type is required when providing raw base64|Image data is empty|input entries must include either path or data/i.test(value))
    return "reference-unreadable";
  if (/还没有选择出图模型/.test(value)) return "unselected";
  if (/exhausted the resolved image chain/i.test(value)) {
    if (/credentials unavailable|invalid credentials|HTTP 401\b|HTTP 403\b/i.test(value))
      return "credentials";
    if (/unsupported|does not support (?:model API|image generation)|不支持(?:生成图片|生图)/i.test(value)) return "unsupported";
    if (/HTTP 402\b|HTTP 429\b|insufficient.?quota|billing|quota/i.test(value))
      return "quota";
    return "exhausted";
  }
  if (
    /credentials unavailable|invalid credentials|HTTP 401\b|HTTP 403\b|unauthorized|authentication failed/i.test(
      value,
    )
  ) {
    return "credentials";
  }
  if (
    /HTTP 402\b|HTTP 429\b|insufficient.?quota|billing|out of credit|rate.?limit|余额不足|欠费/i.test(
      value,
    )
  ) {
    return "quota";
  }
  if (
    /unsupported [\w.-]+|does not support (?:model API|image generation)|不支持(?:生成图片|生图)|Skipping unsupported image model API/i.test(
      value,
    )
  ) {
    return "unsupported";
  }
  if (/^Image generation\b/i.test(value) && /fail|error|unable/i.test(value))
    return "exhausted";
  // Model-only retry block. The chat model must see it; the projection must not.
  if (/不要再次调用 generate_image/.test(value)) return "exhausted";
  return null;
}

const GENERATED_IMAGE_FAILURE_TEXT_ZH: Record<GeneratedImageFailureKind, string> =
  {
    credentials:
      "出图失败：出图模型的 API Key 无效或未配置。请到「AI 服务接入」检查密钥后重试。",
    quota:
      "出图失败：可能是账户额度不足、欠费，或请求过于频繁。请到供应商控制台查看余额与用量后重试。",
    unsupported:
      "出图失败：当前模型不支持生成图片，请选择其他模型。",
    "api-unavailable": "出图失败：当前模型的生图接口尚未接入。",
    "upstream-not-found": "出图失败：生图服务报告上游错误（HTTP 404），未提供具体原因。",
    "not-found": "出图失败：生图服务返回 HTTP 404，未说明未找到的资源。",
    "invalid-args":
      "出图失败：宽高比或尺寸参数无效。请重试；常用比例为 1:1、16:9、9:16。",
    "model-missing":
      "出图失败：当前模型的生图服务不可用，请选择其他模型后重试。",
    "reference-unsupported":
      "出图失败：当前连接的图片服务不接受参考图。可以不附参考图重试，或换用支持参考图的模型。",
    "reference-unreadable":
      "出图失败：参考图读取失败。请确认图片仍在会话工作目录中、格式为 PNG／JPEG／WebP／GIF 后重试。",
    unselected: "出图失败：当前模型不支持生成图片，请选择其他模型。",
    exhausted: "出图失败：未获得具体失败原因。",
  };

/** Model replies sometimes echo `![alt](/…/tmp/omp-image-….png)`. Spaces in the path keep Markdown from parsing it, and the picture is already shown from the session record. */
export function stripGeneratedImageMarkdown(text: string): string {
  const stripped = text.replace(
    /!\[[^\]]*\]\(\s*<?[^)\n]*omp-image-[^)\n]*>?\s*\)/g,
    "",
  );
  if (stripped === text) return text;
  return stripped
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^\n+|\n+$/g, "");
}

function stripGeneratedImageTempPaths(text: string): string {
  return text
    .split("\n")
    .filter((line) => !/(?:^|\s)(?:\/|[A-Za-z]:\\)\S+/.test(line))
    .join("\n")
    .trim();
}

/**
 * Projection/UI text for generate_image tool output. Keeps success lines, drops
 * temp paths, and rewrites known failures into short user-facing Chinese.
 */
export function generatedImageDisplayText(text: string): string {
  const cleaned = stripGeneratedImageTempPaths(text);
  if (!cleaned) return cleaned;
  const kind = classifyGeneratedImageFailure(cleaned);
  return kind ? GENERATED_IMAGE_FAILURE_TEXT_ZH[kind] : cleaned;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseJsonRecord(value: unknown): Record<string, unknown> | null {
  if (isRecord(value)) return value;
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** True for generate_image, including OMP's write → xd://generate_image wrap and xdev tool results. */
export function isGenerateImageToolCall(
  toolName: unknown,
  args?: unknown,
  result?: unknown,
): boolean {
  if (toolName === "generate_image") return true;
  if ((toolName === "write" || toolName === "eval") && isRecord(result)) {
    const details = isRecord(result.details) ? result.details : null;
    const xdev = details && isRecord(details.xdev) ? details.xdev : null;
    if (xdev?.tool === "generate_image") return true;
  }
  if (toolName !== "write" || args == null) return false;
  const text = typeof args === "string" ? args : JSON.stringify(args);
  return text.includes("xd://generate_image");
}

/** True for generate_image, including OMP's write → xd://generate_image wrap. */
export function isGenerateImageToolCard(tool: {
  name: string;
  args?: string;
}): boolean {
  return isGenerateImageToolCall(tool.name, tool.args);
}

/** Pull `subject` from generate_image args, including write → xd://generate_image. */
export function generatedImageSubjectFromArgs(args: unknown): string | null {
  const root = parseJsonRecord(args);
  if (!root) return null;
  if (typeof root.subject === "string" && root.subject.trim())
    return root.subject.trim();
  const content = parseJsonRecord(root.content) ?? root.content;
  if (isRecord(content) && typeof content.subject === "string" && content.subject.trim())
    return content.subject.trim();
  return null;
}

/** Safe default basename for the save dialog; keeps CJK, drops path punctuation. */
export function generatedImageSuggestedBasename(
  args: unknown,
  index: number,
): string {
  const subject = generatedImageSubjectFromArgs(args);
  const base = (subject ?? "generated-image")
    .normalize("NFKC")
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80)
    .replace(/[. ]+$/g, "");
  const name = base || "generated-image";
  return index > 0 ? `${name}-${index + 1}` : name;
}
