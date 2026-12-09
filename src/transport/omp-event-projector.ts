import { projectOmpUiFrame } from "./omp-ui-event";
import type { AskQuestion } from "../shared/ask";
import { createHash } from "node:crypto";
import { ompMutationPaths } from "../shared/omp-mutation-paths.js";
import { isRecord, ompEmptyReplyRetryExhausted, type OmpServerFrame } from "../shared/omp-protocol.js";
import { type TurnPart } from "../shared/agent.js";
import { z } from "zod";
import {
  generatedImageDisplayText,
  isGenerateImageToolCall,
} from "../shared/generated-image.js";
import { ompMessageKey, ompMessageTimestamp } from "./omp-message-key.js";
import { subagentOutput } from "./omp-subagent-output.js";
import type { OmpRuntimeOrigin } from "../shared/omp-provenance.js";
import type { OmpMessageBlock } from "../shared/omp-message-block";
import { ompMessageStepFields, ompToolStepFields } from "./omp-message-steps";
import { modelAccessBlockMessage } from "../shared/reply-service-error";
import type { ScheduledRunReport } from "../shared/scheduled";

const subagentFields = {
  id: z.string().min(1).max(200),
  index: z.number().int().nonnegative(),
  agent: z.string().min(1).max(120),
  parentToolCallId: z.string().min(1).max(200).optional(),
  description: z.string().max(180).optional(),
};
const subagentLifecycle = z.object({
  ...subagentFields,
  status: z.enum(["started", "completed", "failed", "aborted"]),
});
const subagentProgress = z.object({
  parentToolCallId: subagentFields.parentToolCallId,
  task: z.string().max(20_000),
  progress: z.object({
    ...subagentFields,
    status: z.enum(["pending", "running", "completed", "failed", "aborted"]),
    currentTool: z.string().max(200).optional(),
    recentOutput: z.array(z.string().max(12_000)).max(100).optional(),
    extractedToolData: z.unknown().optional(),
  }),
});

export type BosagentRuntimeEvent = { readonly origin?: OmpRuntimeOrigin } & (
  | {
      sessionId: string;
      type: "runtime.message";
      phase: "start" | "update" | "end";
      messageId: string;
      messageKey?: string;
      role: "user" | "assistant";
      text: string;
      queueKind?: "steer" | "followUp";
      parts?: TurnPart[];
      blocks?: OmpMessageBlock[];
      contentIndex?: number;
      textPhase?: "text_start" | "text_delta" | "text_end";
      thinkingPhase?: "thinking_start" | "thinking_delta" | "thinking_end";
      finalReply?: boolean;
      stopReason?: "error";
      error?: string;
      scheduledReport?: { jobId: string; report: ScheduledRunReport };
    }
  // The pinned bridge protects provider safety AND native explicit tool policies.
  | {
      sessionId: string;
      type: "runtime.ui-request";
      requestId: string;
      method: "confirm" | "select" | "input" | "editor" | "ask";
      questions?: AskQuestion[];
      title: string;
      message?: string;
      placeholder?: string;
      prefill?: string;
      options?: string[];
      selectionMarker?: "radio" | "checkbox";
      checkedIndices?: number[];
      markableCount?: number;
      canGoForward?: boolean;
      helpText?: string;
      toolCallId?: string;
      toolName?: string;
      providerSafety?: boolean;
      nativeSubagentId?: string;
      approvalArgs?: string;
      approvalSource?: "eval-prelude";
    }
  | { sessionId: string; type: "runtime.ui-cancel"; requestId: string }
  | { sessionId: string; type: "runtime.settled" }
  | { sessionId: string; type: "runtime.empty-reply" }
  | {
      sessionId: string;
      type: "runtime.prompt-result";
      status: "completed" | "aborted" | "error";
      requestId?: string;
      agentInvoked?: boolean;
      sessionSettled?: boolean;
      error?: string;
    }
  | { sessionId: string; type: "runtime.command-output"; text: string }
  | {
      sessionId: string;
      type: "runtime.activity";
      activity: "started" | "ended";
    }
  | {
      sessionId: string;
      type: "runtime.tool";
      phase: "start" | "update" | "end";
      callId?: string;
      name?: string;
      args?: string;
      mutationPaths?: string[];
      output?: string;
      isError?: boolean;
      detailTruncated?: boolean;
      browserImages?: Array<{
        mimeType: "image/png" | "image/jpeg" | "image/webp";
        data: string;
      }>;
    }
  | {
      sessionId: string;
      type: "runtime.subagent";
      nativeId: string;
      index: number;
      agent: string;
      status:
        | "started"
        | "pending"
        | "running"
        | "completed"
        | "failed"
        | "aborted";
      parentToolCallId?: string;
      description?: string;
      task?: string;
      currentTool?: string;
      output?: string;
      outputTruncated?: boolean;
    }
  | {
      sessionId: string;
      type: "runtime.subagent-stream";
      nativeId: string;
      sourceMessageId?: string;
      event: Extract<BosagentRuntimeEvent, { type: "runtime.message" | "runtime.tool" | "runtime.activity" }>;
    }
  | {
      sessionId: string;
      type: "runtime.status";
      status: "ready" | "interrupted" | "diagnostic" | "memory-recall-unavailable";
      reason?: "user_stop" | "process_failure";
      message?: string;
    });

function sanitizePromptError(value: string, httpStatus?: unknown): string {
  const blockMessage = modelAccessBlockMessage(value, httpStatus);
  if (blockMessage) return blockMessage;
  return value
    .replace(
      /\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{12,}|Bearer\s+\S+)\b/gi,
      "[REDACTED]",
    )
    .replace(
      /(?:api[_-]?key|token|secret|password)\s*[:=]\s*[^\s,;]+/gi,
      "credential=[REDACTED]",
    )
    .replace(/(?:\/Users\/[^\s]+|\/home\/[^\s]+|[A-Z]:\\[^\s]+)/g, "[PATH]")
    .slice(0, 2000);
}

export function extractOmpPlainText(
  value: unknown,
): { role: "user" | "assistant"; text: string } | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const message = value as Record<string, unknown>;
  if (message.role !== "user" && message.role !== "assistant") return undefined;
  const content = message.content;
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content
            .filter(
              (item) =>
                item &&
                typeof item === "object" &&
                !Array.isArray(item) &&
                (item as Record<string, unknown>).type === "text" &&
                typeof (item as Record<string, unknown>).text === "string",
            )
            .map((item) => (item as Record<string, string>).text)
            .join("")
        : "";
  return { role: message.role, text: text.slice(0, 300_000) };
}

/** Display content only; images and provider metadata never cross this boundary. */
export function extractOmpTurnParts(content: unknown): TurnPart[] {
  if (typeof content === "string")
    return [
      {
        type: "text",
        text: content.slice(0, 300_000),
        thinking: "",
        contentIndex: 0,
      },
    ];
  if (!Array.isArray(content)) return [];
  const parts: TurnPart[] = [];
  for (const [contentIndex, item] of content.entries()) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    if (item.type === "toolCall" && typeof item.id === "string") {
      const last = parts.at(-1);
      if (last?.type === "tools") last.ids.push(item.id.slice(0, 200));
      else parts.push({ type: "tools", ids: [item.id.slice(0, 200)] });
    } else if (
      (item.type === "text" && typeof item.text === "string") ||
      (item.type === "thinking" && typeof item.thinking === "string")
    ) {
      const thinking = item.type === "thinking";
      const last = parts.at(-1);
      const sameContentKind =
        last?.type === "text" &&
        (thinking
          ? !last.text && Boolean(last.thinking)
          : Boolean(last.text) && !last.thinking);
      if (sameContentKind) {
        if (thinking)
          last.thinking = (last.thinking + item.thinking).slice(0, 300_000);
        else last.text = (last.text + item.text).slice(0, 300_000);
      } else {
        parts.push({
          type: "text",
          text: thinking ? "" : item.text.slice(0, 300_000),
          thinking: thinking ? item.thinking.slice(0, 300_000) : "",
          contentIndex,
        });
      }
    }
  }
  return parts;
}

function toolDetails(frame: OmpServerFrame) {
  const result =
    frame.type === "tool_execution_update" ? frame.partialResult : frame.result;
  let output =
    result && typeof result === "object" && !Array.isArray(result)
      ? extractOmpTurnParts((result as Record<string, unknown>).content)
          .filter((part) => part.type === "text")
          .map((part) => part.text)
          .join("")
          .slice(0, 300_000)
      : undefined;
  if (isGenerateImageToolCall(frame.toolName, frame.args, result) && output) {
    const display = generatedImageDisplayText(output).slice(0, 300_000);
    output = display || undefined;
  }
  const browserImages: Array<{
    mimeType: "image/png" | "image/jpeg" | "image/webp";
    data: string;
  }> = [];
  if (
    frame.type === "tool_execution_end" &&
    frame.toolName === "eval" &&
    result &&
    typeof result === "object" &&
    !Array.isArray(result)
  ) {
    const value = result as Record<string, unknown>,
      details = value.details as Record<string, unknown> | undefined;
    const digests = new Set<string>();
    if (Array.isArray(details?.statusEvents))
      for (const event of details.statusEvents) {
        if (
          !isRecord(event) ||
          (event.op !== "browser" && event.op !== "computer") ||
          !Array.isArray(event.bosagentBrowserImages)
        )
          continue;
        for (const image of event.bosagentBrowserImages) {
          if (!isRecord(image)) continue;
          const mimeType = image.mimeType;
          if (
            (mimeType === "image/png" ||
              mimeType === "image/jpeg" ||
              mimeType === "image/webp") &&
            typeof image.sha256 === "string"
          )
            digests.add(mimeType + ":" + image.sha256);
        }
      }
    const browser = digests.size > 0;
    if (browser && Array.isArray(value.content))
      for (const raw of value.content) {
        if (!raw || typeof raw !== "object") continue;
        const image = raw as Record<string, unknown>;
        if (
          image.type === "image" &&
          (image.mimeType === "image/png" ||
            image.mimeType === "image/jpeg" ||
            image.mimeType === "image/webp") &&
          typeof image.data === "string" &&
          image.data.length > 0 &&
          image.data.length <= 2_000_000 &&
          /^[A-Za-z0-9+/]+={0,2}$/.test(image.data)
        ) {
          const hash = createHash("sha256")
            .update(Buffer.from(image.data, "base64"))
            .digest("hex");
          if (digests.has(image.mimeType + ":" + hash))
            browserImages.push({ mimeType: image.mimeType, data: image.data });
        }
        if (browserImages.length >= 8) break;
      }
  }
  const mutationPaths = ompMutationPaths(
    typeof frame.toolName === "string" ? frame.toolName : "",
    frame.args,
  );
  const args = frame.args === undefined ? undefined : typeof frame.args === "string" ? frame.args : JSON.stringify(frame.args);
  return {
    ...ompToolStepFields(args, result),
    ...(browserImages.length ? { browserImages } : {}),
    ...(mutationPaths.length ? { mutationPaths } : {}),
    ...(args !== undefined ? { args: args.slice(0, 100_000) } : {}),
    ...(output !== undefined ? { output } : {}),
    ...(typeof frame.isError === "boolean" ? { isError: frame.isError } : {}),
  };
}

export function projectOmpFrame(
  sessionId: string,
  frame: OmpServerFrame,
): BosagentRuntimeEvent | undefined {
  if (frame.type === "subagent_event" && isRecord(frame.payload)) {
    const payload = frame.payload;
    if (typeof payload.id !== "string" || payload.id.length === 0 || payload.id.length > 200 || !isRecord(payload.event)) return undefined;
    const childEvent = payload.event;
    let projected: BosagentRuntimeEvent | undefined;
    if (["message_start", "message_update", "message_end"].includes(String(childEvent.type))) {
      const timestamp = typeof childEvent.message === "object" && childEvent.message !== null && !Array.isArray(childEvent.message) && typeof (childEvent.message as Record<string, unknown>).timestamp === "number"
        ? (childEvent.message as Record<string, unknown>).timestamp as number
        : 0;
      projected = projectOmpFrame(sessionId, {
        type: String(childEvent.type),
        messageId: `subagent:${payload.id}:${timestamp}`,
        message: childEvent.message,
        assistantMessageEvent: childEvent.assistantMessageEvent,
      });
    } else if (["agent_start", "agent_end", "tool_execution_start", "tool_execution_update", "tool_execution_end"].includes(String(childEvent.type))) {
      projected = projectOmpFrame(sessionId, childEvent as OmpServerFrame);
    }
    if (!projected || !["runtime.message", "runtime.tool", "runtime.activity"].includes(projected.type)) return undefined;
    return { sessionId, type: "runtime.subagent-stream", nativeId: payload.id, event: projected as Extract<BosagentRuntimeEvent, { type: "runtime.message" | "runtime.tool" | "runtime.activity" }> };
  }
  if (frame.type === "subagent_lifecycle") {
    const parsed = subagentLifecycle.safeParse(frame.payload);
    if (!parsed.success) return undefined;
    const { id, ...fields } = parsed.data;
    return { sessionId, type: "runtime.subagent", nativeId: id, ...fields };
  }
  if (frame.type === "subagent_progress") {
    const parsed = subagentProgress.safeParse(frame.payload);
    if (!parsed.success) return undefined;
    const { progress, ...fields } = parsed.data;
    const {
      id,
      recentOutput,
      extractedToolData,
      parentToolCallId: _innerOwner,
      ...display
    } = progress;
    const output = subagentOutput(progress.status, extractedToolData, recentOutput);
    return {
      sessionId,
      type: "runtime.subagent",
      nativeId: id,
      ...fields,
      ...display,
      ...(output !== undefined ? { output: output.text, outputTruncated: output.truncated } : {}),
    };
  }
  if (frame.type === "extension_ui_request") return projectOmpUiFrame(sessionId, frame) ?? undefined;
  if (["message_start", "message_update", "message_end"].includes(frame.type)) {
    const projected = extractOmpPlainText(frame.message);
    if (!projected) return undefined;
    const messageId =
      typeof frame.messageId === "string" ? frame.messageId.slice(0, 200) : "";
    if (!messageId) return undefined;
    const phase =
      frame.type === "message_start"
        ? "start"
        : frame.type === "message_update"
          ? "update"
          : "end";
    const parts = extractOmpTurnParts(
      (frame.message as Record<string, unknown>).content,
    );
    const messageKey = ompMessageKey(frame.message);
    const timestamp = ompMessageTimestamp(frame.message);
    const nativeEvent = isRecord(frame.assistantMessageEvent)
      ? frame.assistantMessageEvent.type
      : undefined;
    const nativeMessage = frame.message as Record<string, unknown>;
    const queueKind =
      projected.role === "user"
        ? {
            queueKind:
              nativeMessage.steering === true
                ? ("steer" as const)
                : ("followUp" as const),
          }
        : {};
    return {
      sessionId,
      type: "runtime.message",
      phase,
      messageId,
      role: projected.role,
      text: projected.text,
      ...(projected.role === "assistant" ? ompMessageStepFields(frame) : {}),
      ...(messageKey ? { messageKey } : {}),
      ...queueKind,
      ...(phase === "end" &&
      projected.role === "assistant" &&
      nativeMessage.stopReason === "stop" &&
      projected.text.trim()
        ? { finalReply: true }
        : {}),
      ...(phase === "end" &&
      projected.role === "assistant" &&
      nativeMessage.stopReason === "error"
        ? {
            stopReason: "error" as const,
            ...(typeof nativeMessage.errorMessage === "string" && nativeMessage.errorMessage.trim()
              ? { error: sanitizePromptError(nativeMessage.errorMessage, nativeMessage.errorStatus) }
              : {}),
          }
        : {}),
      ...(nativeEvent === "thinking_start" ||
      nativeEvent === "thinking_delta" ||
      nativeEvent === "thinking_end"
        ? { thinkingPhase: nativeEvent }
        : {}),
      ...(messageKey ||
      parts.some((part) => part.type === "tools" || part.thinking)
        ? {
            parts: parts.map((part) =>
              part.type === "text"
                ? {
                    ...part,
                    messageId,
                    ...(messageKey ? { messageKey } : {}),
                    ...(timestamp ? { timestamp } : {}),
                  }
                : part,
            ),
          }
        : {}),
    };
  }
  switch (frame.type) {
    case "command_output":
      return typeof frame.text === "string"
        ? {
            sessionId,
            type: "runtime.command-output",
            text: frame.text.slice(0, 300_000),
          }
        : undefined;
    case "auto_retry_end":
      return ompEmptyReplyRetryExhausted(frame) ? { sessionId, type: "runtime.empty-reply" } : undefined;
    case "session_settled":
      return { sessionId, type: "runtime.settled" };
    case "prompt_result":
      if (
        frame.status === "completed" ||
        frame.status === "aborted" ||
        frame.status === "error"
      ) {
        return {
          sessionId,
          type: "runtime.prompt-result",
          status: frame.status,
          ...(typeof frame.id === "string" ? { requestId: frame.id } : {}),
          ...(typeof frame.agentInvoked === "boolean"
            ? { agentInvoked: frame.agentInvoked }
            : {}),
          ...(typeof frame.sessionSettled === "boolean"
            ? { sessionSettled: frame.sessionSettled }
            : {}),
          ...(frame.status === "error" &&
          frame.error &&
          typeof frame.error === "object" &&
          typeof (frame.error as Record<string, unknown>).message === "string"
            ? {
                error: sanitizePromptError(
                  (frame.error as Record<string, unknown>).message as string,
                  (frame.error as Record<string, unknown>).httpStatus,
                ),
              }
            : {}),
        };
      }
      return undefined;
    case "agent_start":
      return { sessionId, type: "runtime.activity", activity: "started" };
    case "agent_end":
      return { sessionId, type: "runtime.activity", activity: "ended" };
    case "tool_execution_start":
    case "tool_execution_update":
    case "tool_execution_end": {
      const result =
        frame.type === "tool_execution_update" ? frame.partialResult : frame.result;
      const name = isGenerateImageToolCall(frame.toolName, frame.args, result)
        ? "generate_image"
        : typeof frame.toolName === "string"
          ? frame.toolName
          : undefined;
      return {
        sessionId,
        type: "runtime.tool",
        phase:
          frame.type === "tool_execution_start"
            ? "start"
            : frame.type === "tool_execution_update"
              ? "update"
              : "end",
        ...(typeof frame.toolCallId === "string"
          ? { callId: frame.toolCallId }
          : {}),
        ...(name !== undefined ? { name } : {}),
        ...toolDetails(frame),
      };
    }
    default:
      return undefined;
  }
}
