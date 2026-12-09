import type { AgentStateView as AgentState } from "../../shared/agent";

export type ConversationStatusTone =
  | "idle"
  | "active"
  | "success"
  | "warning"
  | "danger";

export function conversationStatusKey(status: AgentState["status"]): string {
  return `chat.status.${status}`;
}

export function conversationStatusIsExecuting(
  status: AgentState["status"] | undefined,
): boolean {
  return (
    status === "starting" ||
    status === "running" ||
    status === "stopping" ||
    status === "retrying" ||
    status === "compacting"
  );
}

export function conversationStatusTone(
  status: AgentState["status"],
): ConversationStatusTone {
  switch (status) {
    case "starting":
    case "running":
    case "retrying":
    case "compacting":
    case "stopping":
    case "waiting_input":
      return "active";
    case "settled":
    case "stopped":
      return "success";
    case "failed":
      return "danger";
    case "idle":
      return "idle";
  }
}

export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  return `${Math.floor(seconds / 60)} m ${String(seconds % 60).padStart(2, "0")} s`;
}

export type TurnElapsedFormat =
  | { key: "message.elapsedLessThanSecond" }
  | {
      key: "message.elapsedSeconds";
      values: { seconds: number; count: number };
    }
  | {
      key: "message.elapsedMinutes";
      values: { minutes: number; seconds: string };
    };

export function formatTurnElapsed(ms: number): TurnElapsedFormat {
  if (!Number.isFinite(ms) || ms < 1_000)
    return { key: "message.elapsedLessThanSecond" };
  const seconds = Math.floor(ms / 1_000);
  if (seconds < 60)
    return {
      key: "message.elapsedSeconds",
      values: { seconds, count: seconds },
    };
  return {
    key: "message.elapsedMinutes",
    values: {
      minutes: Math.floor(seconds / 60),
      seconds: String(seconds % 60).padStart(2, "0"),
    },
  };
}

/** 活跃轮整轮只显示一个活动态。返回稳定的标签键（process.*），由渲染层用当前语言解析。 */
export function processSummaryLabel(input: {
  hasThinking: boolean;
  turnActive: boolean;
  hasTools: boolean;
  stopped?: boolean;
}):
  | "process.stopped"
  | "process.thinking"
  | "process.thought"
  | "process.withTools"
  | "process.thinkingOnly" {
  if (input.stopped) return "process.stopped";
  if (input.turnActive)
    return input.hasThinking || !input.hasTools
      ? "process.thinking"
      : "process.withTools";
  if (input.hasThinking) return "process.thought";
  return input.hasTools ? "process.withTools" : "process.thinkingOnly";
}


export function shouldShowNoVisibleReply(input: {
  streaming: boolean;
  hasReplyText: boolean;
  hasProcess: boolean;
  hasWorkers: boolean;
}): boolean {
  return (
    !input.streaming &&
    !input.hasReplyText &&
    !input.hasProcess &&
    !input.hasWorkers
  );
}

/** 思考行摘要：按 PI-Desktop 把原文空白压成一行。超长由样式从尾部省略，
 * 保留开头；进行中的全文在展开的思考正文里持续渲染。 */
export function thinkingPreview(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
