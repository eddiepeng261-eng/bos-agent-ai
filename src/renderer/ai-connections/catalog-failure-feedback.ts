type CatalogFeedback = {
  key: "fetchAuthError" | "fetchNetworkError" | "fetchFallbackNotice" | "fetchCatalogUnavailable" | "fetchHttpError";
  kind: "warning" | "danger";
  status?: number;
};

/** Classify only catalog evidence, never IPC channel names or arbitrary auth text. */
export function catalogFailureFeedback(error: unknown): CatalogFeedback {
  const message = error instanceof Error ? error.message : String(error);
  // Electron serializes Error.message and prefixes it with 'bosagent:auth'.
  // Only the catalog client's explicit HTTP marker proves an HTTP outcome.
  const match = /\bHTTP\s+([45]\d{2})\b/iu.exec(message);
  const status = match ? Number(match[1]) : undefined;
  if (status === 401 || status === 403)
    return { key: "fetchAuthError", kind: "danger", status };
  if (status === 404)
    return { key: "fetchCatalogUnavailable", kind: "warning", status };
  if (status !== undefined)
    return { key: "fetchHttpError", kind: "danger", status };
  if (/timeout|network|无法连接模型服务|读取模型目录超时/iu.test(message))
    return { key: "fetchNetworkError", kind: "danger" };
  return { key: "fetchFallbackNotice", kind: "warning" };
}
