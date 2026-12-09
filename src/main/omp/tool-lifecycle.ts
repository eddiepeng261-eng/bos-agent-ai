import type { ToolCard } from "../../shared/agent.js";

/** A settled run cannot still own running cards. Missing terminal evidence is
 * unknown, never an invented successful result. The native end may arrive late. */
export function settleToolCards(tools: ToolCard[], now = Date.now()): ToolCard[] {
  if (!tools.some(tool => tool.status === "running" || tool.status === "pending")) return tools;
  return tools.map(tool => tool.status === "running" || tool.status === "pending"
    ? { ...tool, status: "unknown", elapsedMs: Math.max(0, now - tool.startedAt),
        output: tool.output || "本轮已结束，但未收到该工具的完成事件；结果未知。" }
    : tool);
}
