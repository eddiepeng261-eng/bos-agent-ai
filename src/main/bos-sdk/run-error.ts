import { replyServiceError } from "../../shared/reply-service-error";

/** Persist known user-facing failure signatures, never arbitrary provider bodies. */
export function savedRunError(error?: string | null) {
  if (!error) return undefined;
  const serviceError = replyServiceError(error);
  if (serviceError) return { code: serviceError.code, message: serviceError.message };
  const code = /ECONN|ENOTFOUND|fetch failed|network|socket|网络|断网/i.test(
    error,
  )
    ? "network"
    : /timeout|timed out|stalled|超时/i.test(error)
      ? "timeout"
      : /finish_reason|stream.*closed/i.test(error)
        ? "stream_interrupted"
        : "execution_failed";
  const message =
    code === "network"
      ? "网络连接中断，本轮执行未能完成。"
      : code === "timeout"
        ? "等待模型响应超时，本轮执行未能完成。"
        : code === "stream_interrupted"
          ? "模型响应流提前结束，本轮执行未能完成。"
          : "本轮执行失败。";
  const signatures = error.match(
    /\b(?:ECONNRESET|ECONNREFUSED|ECONNABORTED|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|EPIPE|UND_ERR_[A-Z_]+)\b|fetch failed|socket (?:closed|hang up)|timed out|timeout|No finish_reason received|stream (?:was )?closed/gi,
  );
  const detail = signatures
    ? [...new Set(signatures)].slice(0, 4).join("; ")
    : undefined;
  return {
    code,
    message,
    ...(code !== "execution_failed" && detail ? { detail } : {}),
  };
}
