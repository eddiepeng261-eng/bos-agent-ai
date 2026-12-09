import { classifyDiagnosticFailure, type DiagnosticFailureClassification } from '../../../shared/diagnostics-failure.js';
import type { GatewayReason } from '../../../shared/diagnostics.js';
import type { ModelTransportObservation } from '../model-transport-observation.js';
import { dashscopeNativeMultimodalUrl } from "./dashscope-aigc.js";
import { generateWithCommunityImage } from "./community-image.js";
import { resolveImageTransport } from "./resolve.js";
import { referenceImages } from "./references.js";
import { generateOpenAiResponsesImage, useOpenAiResponsesImage } from "./openai-responses.js";
import type { ImageTransport, OpenAiImageGenerationBody } from "./types.js";

export type AdaptedImageDispatchResult =
  | { ok: true; status: number; body: string }
  | { ok: false; status: number; message: string; reason: GatewayReason };

type ImageFailure = Omit<DiagnosticFailureClassification, 'reasonCode'> & {
  reasonCode: Exclude<DiagnosticFailureClassification['reasonCode'], 'stdout_closed' | 'protocol_invalid' | 'process_exit' | 'schema_invalid' | 'empty_reply'>;
};
function classifyImageFailure(error: unknown): ImageFailure {
  try {
    const result = classifyDiagnosticFailure(error);
    switch (result.reasonCode) {
      case 'stdout_closed': case 'protocol_invalid': case 'process_exit': case 'schema_invalid': case 'empty_reply':
        return { ...result, reasonCode: 'unknown' };
      default: return { ...result, reasonCode: result.reasonCode };
    }
  } catch { return { reasonCode: 'unknown' }; }
}

const DASHSCOPE_SUFFIX = "/services/aigc/multimodal-generation/generation";
const IMAGE_API_UNAVAILABLE = "Current model's image generation API is not integrated";

function adapterBaseUrl(baseUrl: string, api: ImageTransport): string | null {
  if (api === "dashscope") {
    const native = dashscopeNativeMultimodalUrl(baseUrl);
    if (!native?.endsWith(DASHSCOPE_SUFFIX)) return null;
    return native.slice(0, -DASHSCOPE_SUFFIX.length);
  }
  try {
    return new URL(baseUrl).toString().replace(/\/+$/u, "");
  } catch {
    return null;
  }
}

function geminiAspectRatio(size: string | undefined): string | undefined {
  if (size === "1024x1024") return "1:1";
  if (size === "1024x1536") return "9:16";
  if (size === "1536x1024") return "16:9";
  return undefined;
}

function communityImagesToOpenAi(
  results: Awaited<ReturnType<typeof generateWithCommunityImage>>,
): { created: number; data: Array<{ url: string } | { b64_json: string }> } | null {
  const data: Array<{ url: string } | { b64_json: string }> = [];
  for (const item of results) {
    if (item.data.kind === "url" && item.data.url) data.push({ url: item.data.url });
    else if (item.data.kind === "base64" && item.data.bytes) {
      data.push({ b64_json: item.data.bytes });
    }
  }
  if (!data.length) return null;
  return { created: Math.floor(Date.now() / 1000), data };
}

type ImageRefusal = "image_model_unsupported" | "image_api_unavailable" | "image_upstream";

/** Read at most 8 KiB to identify a capability, endpoint or upstream refusal. */
async function imageRefusal(response: Response, api: ImageTransport): Promise<ImageRefusal | undefined> {
  if ([405, 501].includes(response.status)) return "image_api_unavailable";
  if (![400, 404, 422].includes(response.status)) return;
  const reader = response.clone().body?.getReader();
  if (!reader) return;
  let text = "", bytes = 0;
  try {
    const decoder = new TextDecoder();
    while (bytes < 8192) {
      const part = await reader.read();
      if (part.done) break;
      const chunk = part.value.subarray(0, 8192 - bytes);
      bytes += chunk.length;
      text += decoder.decode(chunk, { stream: true });
    }
    if (response.status === 404 && /cannot post \/[^\s<]*\/images|unrecognized request url|unknown endpoint/i.test(text)) {
      return "image_api_unavailable";
    }
    let error: { message?: unknown; param?: unknown; code?: unknown } | undefined;
    try { error = JSON.parse(text)?.error; } catch { /* Some providers use plain text. */ }
    const message = typeof error?.message === "string" ? error.message : text;
    if (/model[^.\n]{0,200}(?:not supported|not allowed)[^.\n]{0,80}(?:this endpoint|this api)/i.test(message) ||
      (error?.param === "model" && error.code === "invalid_value" && /supported values are/i.test(message))) {
      return "image_api_unavailable";
    }
    if (/does not support image generation|not supported for image generation|不支持(?:生成图片|生图)/i.test(message) ||
      (api === "gemini" && /model does not support (?:the )?(?:requested )?response modalities[^.\n]{0,80}\bIMAGE\b/i.test(message))) {
      return "image_model_unsupported";
    }
    if (response.status === 404 && error?.code === "upstream_error") return "image_upstream";
  } catch { /* The HTTP status remains available when the body cannot be read. */ }
  finally { void reader.cancel().catch(() => {}); }
}

/**
 * Every gateway image call uses `@amaster.ai/pi-image-gen`.
 * The adapter is chosen from the connection baseUrl. Results are folded
 * back to OpenAI Images for OMP.
 */
export async function dispatchCommunityImage(
  baseUrl: string,
  openAiBody: OpenAiImageGenerationBody,
  apiKey: string,
  signal: AbortSignal,
  fetchImpl: typeof fetch = fetch,
  diagnostics?: ModelTransportObservation,
  connectionApi?: string,
): Promise<AdaptedImageDispatchResult> {
  const api = resolveImageTransport(baseUrl, connectionApi);
  if (!api) {
    return { ok: false, status: 501, reason: "image_api_unavailable", message: IMAGE_API_UNAVAILABLE };
  }
  const apiBaseUrl = adapterBaseUrl(baseUrl, api);
  const model = typeof openAiBody.model === "string" ? openAiBody.model.trim() : "";
  const prompt = typeof openAiBody.prompt === "string" ? openAiBody.prompt : "";
  if (!apiBaseUrl || !model || !prompt.trim() || !apiKey.trim()) {
    return { ok: false, status: 400, reason: "image_invalid_request", message: "Invalid image generation request" };
  }
  const n = typeof openAiBody.n === "number" && Number.isFinite(openAiBody.n)
    ? Math.floor(openAiBody.n)
    : undefined;
  const size = typeof openAiBody.size === "string" && openAiBody.size.trim()
    ? openAiBody.size
    : undefined;
  const aspectRatio = api === "gemini" ? geminiAspectRatio(size) : undefined;
  const references = referenceImages(openAiBody);
  if ("error" in references) {
    return { ok: false, status: 400, reason: "image_invalid_request", message: references.error };
  }
  const inputs = references.images;
  let upstreamStatus: number | undefined;
  let refusal: ImageRefusal | undefined;
  let fetchFailure: ImageFailure | undefined;
  const observedFetch: typeof fetch = async (input, init) => {
    diagnostics?.dispatch();
    let response: Response;
    try { response = await fetchImpl(input, { ...init, redirect: "error" }); }
    catch (error) { diagnostics?.sourceFailed(error); fetchFailure = classifyImageFailure(error); throw error; }
    diagnostics?.headers(response);
    if (!response.ok) {
      upstreamStatus = response.status;
      refusal = await imageRefusal(response, api);
    }
    return response;
  };
  try {
    const responsesImage = useOpenAiResponsesImage(baseUrl, connectionApi, model);
    if (responsesImage && n !== undefined && n > 1) {
      return { ok: false, status: 400, reason: 'image_invalid_request', message: 'This image API supports one image per request.' };
    }
    const results = responsesImage ? await generateOpenAiResponsesImage({
      baseUrl: apiBaseUrl, apiKey, model, prompt, size, inputs, fetchImpl: observedFetch, signal,
    }) : await generateWithCommunityImage({
      api,
      apiBaseUrl,
      apiKey,
      model,
      prompt,
      ...(n !== undefined && n > 0 ? { n } : {}),
      ...(api === "gemini" ? {} : size !== undefined ? { size } : {}),
      ...(aspectRatio !== undefined ? { aspectRatio } : {}),
      ...(inputs.length > 0 ? { inputs } : {}),
      fetchImpl: observedFetch,
      signal,
    });
    const openai = communityImagesToOpenAi(results);
    if (!openai) {
      return { ok: false, status: 502, reason: "image_no_images", message: "Image provider returned no images." };
    }
    return { ok: true, status: 200, body: JSON.stringify(openai) };
  } catch (error) {
    if (signal.aborted) throw error;
    diagnostics?.end('upstream_error', error);
    const message = error instanceof Error ? error.message : "Image request failed";
    if (inputs.length > 0 && (upstreamStatus === 404 || upstreamStatus === 405 || upstreamStatus === 501)) {
      // The provider reached the edit endpoint but not an edit protocol it
      // accepts; say so instead of the generic 404 copy, which users read as
      // "the model is broken".
      return { ok: false, status: 501, reason: "image_reference_unsupported",
        message: "This connection's image service does not accept reference images" };
    }
    if (refusal === "image_model_unsupported") {
      return { ok: false, status: 501, reason: refusal, message: "Current model does not support image generation" };
    }
    if (refusal === "image_api_unavailable") {
      return { ok: false, status: upstreamStatus ?? 501, reason: refusal, message: IMAGE_API_UNAVAILABLE };
    }
    if (refusal === "image_upstream") {
      return { ok: false, status: 404, reason: refusal, message: "Image service reported an upstream error (HTTP 404)" };
    }
    if (upstreamStatus === 404) {
      return { ok: false, status: 404, reason: "image_not_found", message: "Image service returned HTTP 404" };
    }
    const reason: GatewayReason = /returned no (?:usable )?images|returned no image data/i.test(message.slice(0, 2048))
      ? 'image_no_images'
      : `image_${fetchFailure?.reasonCode ?? classifyImageFailure(upstreamStatus ? { status: upstreamStatus, cause: error } : error).reasonCode}`;
    return { ok: false, reason, status: upstreamStatus ?? 502, message: message.slice(0, 500) };
  }
}
