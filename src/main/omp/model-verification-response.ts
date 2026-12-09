import type { CustomProviderInput } from "../../shared/auth-types.js";
import type { ModelVerificationDiagnostics } from "../../shared/model-verification-diagnostics.js";
import { ConnectionVerificationError, errorMessage, verificationDetail } from "./model-verification-error.js";
import { hasGeminiVisibleText, inspectResponse } from "./model-verification-content.js";
import type { ModelVerificationTrace } from "./model-verification-trace.js";

type VerificationFacts = Omit<ModelVerificationDiagnostics, "failure">;

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
}
function items(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
function hasText(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

// Wire framing can outweigh generated text. Bound the total separately from
// retained JSON or a single unfinished SSE frame, and release completed frames.
const maxStreamBytes = 4 * 1024 * 1024;
const maxJsonBytes = 1024 * 1024;
const maxFrameBytes = 256 * 1024;

export async function readVerificationResponse(
  response: Response, api: CustomProviderInput["api"], key: string,
  facts: VerificationFacts, trace: ModelVerificationTrace,
): Promise<void> {
  const reader = response.body?.getReader();
  if (!reader) { facts.response = "no_body"; throw new ConnectionVerificationError("reply"); }
  const sizeLimit = (): never => {
    facts.response = "size_limit";
    throw new ConnectionVerificationError("reply");
  };
  let size = 0,
    text = "";
  const decoder = new TextDecoder();
  const streaming = response.headers
    .get("content-type")
    ?.includes("text/event-stream");
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      trace.chunk(value.byteLength);
      // Slice large transport chunks so a coalesced batch is not mistaken for
      // one oversized frame; accept the first text without reading later frames.
      for (let offset = 0; offset < value.byteLength; offset += 16384) {
        const chunk = value.subarray(offset, offset + 16384);
        size += chunk.byteLength;
        if (size > (streaming ? maxStreamBytes : maxJsonBytes)) sizeLimit();
        text += decoder.decode(chunk, { stream: true });
        if (streaming) {
          const frames = text.split(/\r?\n\r?\n/);
          text = frames.pop() ?? "";
          for (const frame of frames) {
            if (Buffer.byteLength(frame) > maxFrameBytes) sizeLimit();
            if (streamReply(frame, key, facts, trace)) return;
          }
          if (Buffer.byteLength(text) > maxFrameBytes) sizeLimit();
        }
      }
    }
    text += decoder.decode();
    if (streaming) {
      if (Buffer.byteLength(text) > maxFrameBytes) sizeLimit();
      if (streamReply(text, key, facts, trace)) return;
      facts.response = "empty_stream";
      throw new ConnectionVerificationError("reply");
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  let data: Record<string, unknown>;
  try {
    data = record(JSON.parse(text));
  } catch {
    facts.response = "invalid_json";
    throw new ConnectionVerificationError("reply");
  }
  inspectResponse(data, facts);
  trace.protocolResponse(api, data);
  const replied =
    api === "anthropic-messages"
      ? items(data.content).some(part => record(part).type === "text" && hasText(record(part).text))
      : api === "google-generative-ai"
        ? hasGeminiVisibleText(data)
        : api === "openai-responses"
          ? items(data.output).some(item => record(item).type === "message" &&
              items(record(item).content).some(part => record(part).type === "output_text" && hasText(record(part).text)))
          : items(data.choices).some(item => hasText(record(record(item).message).content));
  if (data?.error) {
    trace.response(text.slice(0, 8192), text.length > 8192);
    facts.response = "upstream_error";
    throw new ConnectionVerificationError("upstream", verificationDetail(errorMessage(data), key));
  }
  if (!replied) { facts.response = "empty_json"; throw new ConnectionVerificationError("reply"); }
}

/** Ignore keepalives, role announcements and reasoning; require visible model text. */
function streamReply(frame: string, key: string, facts: VerificationFacts, trace: ModelVerificationTrace): boolean {
  const payload = frame
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("\n");
  if (!payload || payload === "[DONE]") return false;
  let data: Record<string, unknown>;
  try {
    data = record(JSON.parse(payload));
  } catch {
    facts.response = "invalid_stream";
    throw new ConnectionVerificationError("reply");
  }
  inspectResponse(data, facts);
  trace.protocolResponse(facts.api, data);
  if (data.error || data.type === "error" || data.type === "response.failed") {
    trace.response(payload.slice(0, 8192), payload.length > 8192);
    facts.response = "upstream_error";
    throw new ConnectionVerificationError("upstream", verificationDetail(errorMessage(data), key));
  }
  const delta = record(data.delta), block = record(data.content_block);
  return (
    hasGeminiVisibleText(data) ||
    items(data.choices).some(item => hasText(record(record(item).delta).content)) ||
    (data.type === "response.output_text.delta" && hasText(data.delta)) ||
    (data.type === "content_block_start" && block.type === "text" && hasText(block.text)) ||
    (data.type === "content_block_delta" && delta.type === "text_delta" && hasText(delta.text))
  );
}
