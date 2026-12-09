import { isDashScopeCompatibleBaseUrl } from "../../../shared/image-model.js";
import type { OpenAiImageGenerationBody } from "./types.js";

/**
 * `compatible-mode/v1/images/generations` 404s on some DashScope hosts.
 * The live request is `@amaster.ai/pi-image-gen`'s dashscopeAdapter.
 * This module only derives that native base URL.
 */
export function dashscopeNativeMultimodalUrl(compatibleBaseUrl: string): string | null {
  try {
    const base = new URL(compatibleBaseUrl);
    const path = base.pathname.replace(/\/+$/u, "");
    const bridgable =
      isDashScopeCompatibleBaseUrl(compatibleBaseUrl) ||
      /\/compatible-mode(?:\/v1)?$/iu.test(path);
    if (!bridgable) return null;
    return `${base.origin}/api/v1/services/aigc/multimodal-generation/generation`;
  } catch {
    return null;
  }
}

/** `1024x1024` → `1024*1024` for DashScope parameters.size. */
export function openaiSizeToDashScope(size: unknown): string | undefined {
  if (typeof size !== "string" || !size.trim()) return undefined;
  const normalized = size.trim().replace(/×/g, "x").replace(/\*/g, "x");
  const match = /^(\d+)\s*x\s*(\d+)$/i.exec(normalized);
  if (!match) return undefined;
  return `${match[1]}*${match[2]}`;
}

export function openaiImageBodyToDashScopeNative(
  body: OpenAiImageGenerationBody,
): Record<string, unknown> | null {
  if (typeof body.model !== "string" || !body.model.trim()) return null;
  if (typeof body.prompt !== "string" || !body.prompt.trim()) return null;
  const content: Array<Record<string, string>> = [];
  const refs = body.image ?? body.input_references;
  if (typeof refs === "string" && refs.trim()) {
    content.push({ image: refs.trim() });
  } else if (Array.isArray(refs)) {
    for (const item of refs) {
      if (typeof item === "string" && item.trim()) {
        content.push({ image: item.trim() });
        continue;
      }
      if (item && typeof item === "object" && !Array.isArray(item)) {
        const row = item as Record<string, unknown>;
        const url =
          typeof row.url === "string"
            ? row.url
            : typeof row.image_url === "string"
              ? row.image_url
              : typeof row.image === "string"
                ? row.image
                : null;
        if (url?.trim()) content.push({ image: url.trim() });
      }
    }
  }
  content.push({ text: body.prompt.trim() });
  const parameters: Record<string, unknown> = {};
  const size = openaiSizeToDashScope(body.size);
  if (size) parameters.size = size;
  if (typeof body.n === "number" && Number.isInteger(body.n) && body.n >= 1) {
    parameters.n = body.n;
  }
  return {
    model: body.model.trim(),
    input: {
      messages: [{ role: "user", content }],
    },
    ...(Object.keys(parameters).length ? { parameters } : {}),
  };
}

/** Sync image calls must not inherit the chat stream Accept header. */
export function dashscopeImageRequestHeaders(headers: Headers): Headers {
  const next = new Headers(headers);
  next.set("accept", "application/json");
  next.delete("x-dashscope-sse");
  return next;
}

/** JSON body, or the last `data:` object when DashScope still answers with SSE. */
export function parseDashScopeImageBody(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    // Fall through to SSE lines.
  }
  let last: unknown = null;
  for (const line of trimmed.split(/\r?\n/u)) {
    if (!line.startsWith("data:")) continue;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") continue;
    try {
      last = JSON.parse(data) as unknown;
    } catch {
      continue;
    }
  }
  return last;
}

/** Pull image URLs / data URLs out of a DashScope multimodal response. */
export function dashscopeNativeImagesToOpenAi(payload: unknown): {
  created: number;
  data: Array<{ url?: string; b64_json?: string }>;
} | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const root = payload as Record<string, unknown>;
  const output = root.output;
  const urls: string[] = [];
  const seen = new Set<string>();
  const walk = (value: unknown): void => {
    if (!value) return;
    if (typeof value === "string") {
      if (
        (/^https?:\/\//i.test(value) || /^data:image\//i.test(value)) &&
        !seen.has(value)
      ) {
        seen.add(value);
        urls.push(value);
      }
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    if (typeof value === "object") {
      const row = value as Record<string, unknown>;
      if (typeof row.image === "string") walk(row.image);
      if (typeof row.url === "string") walk(row.url);
      const imageUrl = row.image_url;
      if (typeof imageUrl === "string") walk(imageUrl);
      else if (imageUrl && typeof imageUrl === "object" && !Array.isArray(imageUrl)) {
        const nested = (imageUrl as Record<string, unknown>).url;
        if (typeof nested === "string") walk(nested);
      }
      for (const nested of Object.values(row)) {
        if (nested && typeof nested === "object") walk(nested);
      }
    }
  };
  walk(output ?? root);
  if (!urls.length) return null;
  const data = urls.map((url) => {
    const dataUrl = /^data:image\/[a-z0-9.+-]+;base64,(.+)$/i.exec(url);
    if (dataUrl?.[1]) return { b64_json: dataUrl[1] };
    return { url };
  });
  return { created: Math.floor(Date.now() / 1000), data };
}

/** HTTP 2xx body with no image. DashScope puts the reason in `code` / `message`. */
export function dashscopeNativeFailure(payload: unknown): string | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const root = payload as Record<string, unknown>;
  const error =
    root.error && typeof root.error === "object" && !Array.isArray(root.error)
      ? (root.error as Record<string, unknown>)
      : root;
  const code = typeof error.code === "string" ? error.code.trim() : "";
  const message = typeof error.message === "string" ? error.message.trim() : "";
  if (!code && !message) return null;
  return [code, message].filter(Boolean).join(": ");
}
