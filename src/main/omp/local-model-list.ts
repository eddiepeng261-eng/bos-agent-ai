import type { ServerResponse } from "node:http";

/** OMP discovers a provider's catalogue at session start. Both spellings occur:
 * bare `models` for `openai-models-list` with `injectV1: false`, and `/v1/models`
 * for catalogues that inject the version segment. */
export function isLocalModelListPath(pathname: string): boolean {
  return pathname === "/models" || pathname === "/v1/models";
}

/**
 * Answer that probe from Main. A session binding owns exactly one model and the
 * gateway rejects every other model id, so reporting the selected model keeps
 * discovery consistent without an upstream call or a credential leaving Main.
 */
export function answerLocalModelList(response: ServerResponse, modelId: string): number {
  const body = JSON.stringify({
    object: "list",
    data: [{ id: modelId, object: "model", name: modelId }],
  });
  response.writeHead(200, {
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  response.end(body);
  return Buffer.byteLength(body, "utf8");
}
