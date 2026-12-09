import type { ConnectionErrorCode } from "../../shared/auth-types.js";
import type { ModelVerificationDiagnostics } from "../../shared/model-verification-diagnostics.js";
import { modelServiceCodeSchema, type ModelServiceCode } from "../../shared/model-verification-diagnostics.js";
const maxDetail = 1024;
const maxBodyBytes = 8192;

/** Only show bounded text, never the configured key or common credential formats. */
export function verificationDetail(value: unknown, key: string): string | undefined {
  if (typeof value !== "string") return undefined;
  let text = value.slice(0, maxBodyBytes);
  if (key) text = text.split(key).join("[redacted]");
  text = text.replace(/\bBearer\s+[^\s,;"']+/gi, "Bearer [redacted]")
    .replace(/((?:api[_-]?key|authorization|token|password|secret)\s*[=:]\s*)[^\s,;"']+/gi, "$1[redacted]")
    .replace(/<[^>]*>/g, " ").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, maxDetail) : undefined;
}

export function errorMessage(data: unknown): unknown {
  const object = (value: unknown): Record<string, unknown> =>
    typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
  const outer = object(data), error = outer.error;
  return typeof error === "string" ? error : object(error).message ?? outer.message ?? object(object(outer.response).error).message;
}

export async function httpErrorDetail(response: Response, key: string, observeBodyChunk?: (bytes: number) => void, observeServiceCode?: (code: ModelServiceCode) => void, observeBody?: (text: string, truncated: boolean, readFailed: boolean) => void): Promise<string> {
  let detail: string | undefined;
  const reader = response.body?.getReader();
  if (reader) {
    let size = 0, text = "", readFailed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error("error_body_deadline")), 500); });
    try {
      const decoder = new TextDecoder();
      while (size < maxBodyBytes) {
        const { value, done } = await Promise.race([reader.read(), deadline]);
        if (done) break;
        try { observeBodyChunk?.(value.byteLength); } catch { /* Observability is best-effort. */ }
        const chunk = value.subarray(0, maxBodyBytes - size);
        size += chunk.byteLength;
        text += decoder.decode(chunk, { stream: true });
      }
      text += decoder.decode();
      try {
        const data = JSON.parse(text);
        detail = verificationDetail(errorMessage(data), key);
        const error = data?.error;
        for (const value of [error?.code, error?.type, error?.status]) {
          const parsed = modelServiceCodeSchema.safeParse(value);
          if (parsed.success) { observeServiceCode?.(parsed.data); break; }
        }
      }
      catch { /* Unstructured bodies may contain arbitrary private data. */ }
    } catch { readFailed = true; /* Keep the HTTP status when the body cannot be read. */ }
    finally {
      clearTimeout(timer);
      try { observeBody?.(text, size >= maxBodyBytes, readFailed); } catch { /* Diagnostics cannot alter HTTP failure. */ }
      void reader.cancel().catch(() => {}); reader.releaseLock();
    }
  }
  if (!reader) { try { observeBody?.("", false, false); } catch { /* Observability is best-effort. */ } }
  return `HTTP ${response.status}${detail ? `: ${detail}` : ""}`;
}

export class ConnectionVerificationError extends Error {
  constructor(readonly code: ConnectionErrorCode, readonly detail?: string, readonly stage?: NonNullable<ModelVerificationDiagnostics["network"]>["stage"]) {
    super(`CONNECTION_${code.toUpperCase()}`);
  }
}
