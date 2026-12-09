import type { ModelHttpAttempt } from "../../shared/model-http-diagnostics.js";

/** Runtime events have a 2 KiB envelope. Complete request history and endpoints
 * live in model.http desktop rows; retain the final content-free request here. */
export function modelRequestMetadata(requests: readonly ModelHttpAttempt[] | undefined): ModelHttpAttempt[] | undefined {
  return requests?.slice(-1).map(request => {
    const { baseEndpoint: _base, requestEndpoint: _request, modelId: _model, ...metadata } = request;
    return metadata;
  });
}
