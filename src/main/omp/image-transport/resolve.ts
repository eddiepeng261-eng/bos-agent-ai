import { dashscopeNativeMultimodalUrl } from "./dashscope-aigc.js";
import type { ImageTransport } from "./types.js";

/** Pick the image protocol from the bound connection. */
export function resolveImageTransport(baseUrl: string, connectionApi?: string): ImageTransport | undefined {
  if (connectionApi === "anthropic-messages") return undefined;
  if (connectionApi === "google-generative-ai") return "gemini";
  if (dashscopeNativeMultimodalUrl(baseUrl)) return "dashscope";
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    if (host === "openrouter.ai" || host.endsWith(".openrouter.ai")) return "openrouter";
    if (host.endsWith(".volces.com")) return "ark";
    if (host === "generativelanguage.googleapis.com") return "gemini";
  } catch {
    return "openai";
  }
  return "openai";
}
