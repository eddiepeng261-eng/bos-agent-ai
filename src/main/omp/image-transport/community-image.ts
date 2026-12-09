// Package exports only the pi tool entry, which depends on another pi.
// Load the provider adapters directly so that entry stays unloaded.
import { getAdapter } from "../../../../node_modules/@amaster.ai/pi-image-gen/dist/providers/index.js";
import type { ImageTransport } from "./types.js";

type CommunityImageData =
  | { kind: "url"; url: string }
  | { kind: "base64"; bytes: string; mimeType: string };

type CommunityGenerate = (
  provider: {
    id: string;
    api: ImageTransport;
    name: string;
    baseUrl: string;
    apiKey: string;
    builtIn: boolean;
  },
  remoteModelId: string,
  params: {
    prompt: string;
    n?: number;
    size?: string;
    aspectRatio?: string;
  },
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
  inputs?: Array<{ bytes: Uint8Array; mimeType: string }>,
) => Promise<Array<{ data: CommunityImageData }>>;

const NAMES: Record<ImageTransport, string> = {
  openai: "OpenAI",
  gemini: "Gemini",
  dashscope: "DashScope",
  openrouter: "OpenRouter",
  ark: "Ark",
};

export type CommunityImageRequest = {
  api: ImageTransport;
  apiBaseUrl: string;
  apiKey: string;
  model: string;
  prompt: string;
  n?: number;
  size?: string;
  aspectRatio?: string;
  /** Reference images for an edit; adapters that accept them switch protocol. */
  inputs?: Array<{ bytes: Uint8Array; mimeType: string }>;
  fetchImpl: typeof fetch;
  signal: AbortSignal;
};

/** Community image adapter. Bytes stay in memory; nothing is written to disk. */
export function generateWithCommunityImage(
  request: CommunityImageRequest,
): Promise<Array<{ data: CommunityImageData }>> {
  const adapter = getAdapter(request.api) as { generate: CommunityGenerate };
  return adapter.generate(
    {
      id: request.api,
      api: request.api,
      name: NAMES[request.api],
      baseUrl: request.apiBaseUrl,
      apiKey: request.apiKey,
      builtIn: false,
    },
    request.model,
    {
      prompt: request.prompt,
      ...(request.n !== undefined ? { n: request.n } : {}),
      ...(request.size !== undefined ? { size: request.size } : {}),
      ...(request.aspectRatio !== undefined ? { aspectRatio: request.aspectRatio } : {}),
    },
    request.fetchImpl,
    request.signal,
    request.inputs,
  );
}
