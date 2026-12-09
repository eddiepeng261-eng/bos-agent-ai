import type { ServerResponse } from "node:http";
import type { OmpModelSelection } from "../../shared/omp-connections.js";
import { OpenAiCompatibleCatalogClient } from "./openai-compatible-catalog.js";
import type { ImageCapability } from "./model-image-capability.js";
import { resolveImageTransport } from "./image-transport/index.js";

const catalogue = new OpenAiCompatibleCatalogClient({ timeoutMs: 3_000 });

/** Main looks up only the model bound to this connection and returns a capability enum. */
export async function answerImageCapability(options: {
  response: ServerResponse;
  target: { baseUrl: string; api: string };
  selection: OmpModelSelection;
  credential: string;
  signal: AbortSignal;
  current(): boolean;
}) {
  const { response, target, selection, credential, signal, current } = options;
  let capability: ImageCapability = "unknown";
  if (!resolveImageTransport(target.baseUrl, target.api)) {
    capability = "api-unavailable";
  } else if (selection.provider.startsWith("bosagent-custom-") || selection.provider === "openrouter") {
    const base = new URL(target.baseUrl);
    if (target.api === "google-generative-ai")
      base.pathname = `${base.pathname.replace(/\/+$/, "").replace(/\/(?:v1beta|v1)$/, "")}/v1`;
    const facts = new Set<ImageCapability>();
    try {
      await catalogue.fetchModels({ baseUrl: base.toString(), apiKey: credential, signal }, (id, fact) => {
        if (id === selection.modelId && fact !== "unknown") facts.add(fact);
      });
      if (facts.size === 1) capability = [...facts][0]!;
    } catch {
      // A missing catalog or failed lookup cannot confirm a negative capability.
    }
  }
  if (signal.aborted || response.destroyed) return;
  const stillCurrent = current();
  response.writeHead(stillCurrent ? 200 : 409, {
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  response.end(JSON.stringify({ capability: stillCurrent ? capability : "unknown" }));
}
