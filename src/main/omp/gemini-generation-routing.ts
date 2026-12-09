import { ompModelIdSchema } from "../../shared/omp-connections.js";

type GeminiAction = "generateContent" | "streamGenerateContent";

function validModelId(modelId: string): boolean {
  return ompModelIdSchema.safeParse(modelId).success &&
    modelId.split("/").every(part => part !== "" && part !== "." && part !== "..");
}

/** Decode only the model portion. Never normalize a raw request path before admission. */
export function parseGeminiGenerationPath(path: string): { modelId: string; action: GeminiAction } | undefined {
  const match = /^\/(?:v1(?:beta)?\/)?models\/(.+):(generateContent|streamGenerateContent)$/u.exec(path);
  // Model IDs only require slash and colon escapes. Reject traversal, backslashes and nested encoding.
  if (!match || /%(?!2f|3a)/iu.test(match[1]!)) return undefined;
  const modelId = decodeURIComponent(match[1]!);
  return validModelId(modelId) ? { modelId, action: match[2] as GeminiAction } : undefined;
}

/** Verification and gateway forwarding share version defaults and model encoding. */
export function geminiGenerationUrl(baseUrl: string | URL, modelId: string, action: GeminiAction): URL {
  const model = modelId.replace(/^models\//u, "");
  if (!validModelId(model)) throw new Error("Invalid Gemini model path");
  const url = new URL(baseUrl);
  const path = url.pathname.replace(/\/+$/u, "");
  const base = /\/v1(?:beta)?$/u.test(path) ? path : `${path}/v1beta`;
  // Preserve namespaces as path segments, as the native OMP Google adapter does.
  url.pathname = `${base}/models/${model.split("/").map(encodeURIComponent).join("/")}:${action}`;
  return url;
}
