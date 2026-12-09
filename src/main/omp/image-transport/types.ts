/** OpenAI-compatible image JSON that OMP's openai-images client posts. */
export type OpenAiImageGenerationBody = {
  model?: unknown;
  prompt?: unknown;
  n?: unknown;
  size?: unknown;
  image?: unknown;
  input_references?: unknown;
};

/** Community `@amaster.ai/pi-image-gen` adapter id, chosen from the connection baseUrl. */
export type ImageTransport = "openai" | "gemini" | "dashscope" | "openrouter" | "ark";
