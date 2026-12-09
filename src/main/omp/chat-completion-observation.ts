import {
  chatCompletionFinishReasons,
  type ChatCompletionObservation,
} from "../../shared/model-transport-diagnostics.js";

const MAX_LINE_CHARS = 16_384;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

function hasText(value: unknown): boolean {
  return typeof value === "string" && Boolean(value.trim());
}

/** Inspect only response shape. At most one bounded SSE line is held in memory. */
export class ChatCompletionStreamObservation {
  private line = "";
  private skipLine = false;
  private damaged = false;
  private sawChoices = false;
  private ended = false;
  private readonly shape: ChatCompletionObservation = {
    coverage: "partial", text: false, thinking: false, toolCalls: false,
  };

  push(chunk: string): void {
    for (let offset = 0; offset < chunk.length;) {
      const newline = chunk.indexOf("\n", offset);
      const end = newline < 0 ? chunk.length : newline;
      if (!this.skipLine) {
        if (this.line.length + end - offset > MAX_LINE_CHARS) {
          this.damaged = this.skipLine = true;
        } else {
          this.line += chunk.slice(offset, end);
        }
      }
      if (newline < 0) break;
      if (!this.skipLine) this.inspectLine(this.line);
      this.line = "";
      this.skipLine = false;
      offset = end + 1;
    }
  }

  private inspectLine(line: string): void {
    if (!line.startsWith("data:")) return;
    const value = line.slice(5).trim();
    if (value === "[DONE]") {
      this.ended = true;
      return;
    }
    try {
      const choices = record(JSON.parse(value)).choices;
      if (!Array.isArray(choices)) {
        this.damaged = true;
        return;
      }
      this.sawChoices ||= choices.length > 0;
      for (const raw of choices) {
        const choice = record(raw);
        const delta = record(choice.delta ?? choice.message);
        const content = delta.content;
        this.shape.text ||= hasText(content) ||
          (Array.isArray(content) && content.some(part => hasText(record(part).text)));
        this.shape.thinking ||= hasText(delta.reasoning_content) || hasText(delta.reasoning);
        this.shape.toolCalls ||= (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0) ||
          Boolean(delta.function_call);
        if (typeof choice.finish_reason !== "string") continue;
        const finish = chatCompletionFinishReasons.find(reason => reason === choice.finish_reason) ?? "other";
        this.shape.finish = this.shape.finish && this.shape.finish !== finish ? "multiple" : finish;
      }
    } catch {
      this.damaged = true;
    }
  }

  finish(completed: boolean): ChatCompletionObservation {
    const complete = completed && !this.damaged && !this.line && this.sawChoices &&
      (this.ended || this.shape.finish !== undefined);
    const result = { ...this.shape, coverage: complete ? "complete" as const : "partial" as const };
    this.line = "";
    return result;
  }
}
