import type { AgentStateView } from "../../shared/agent";
import type { AssistantPart } from "./tool-groups";

export type WorkProcessRun = Pick<AgentStateView, "status" | "error">;

/** Current runtime evidence must identify this turn, not merely the last row.
 * Admission failures can leave a previous reply visible; never relabel it. */
export function workProcessRunForTurn(
  agent: AgentStateView,
  parts: readonly AssistantPart[],
): WorkProcessRun | undefined {
  if (agent.status !== "stopping" && agent.status !== "failed") return undefined;
  if (agent.editorText !== null || agent.finalReplyReceived === null) return undefined;
  const owned = agent.turnParts.some((source) => {
    if (source.type === "tools")
      return parts.some((part) => part.type === "tools" &&
        part.tools.some((tool) => source.ids.includes(tool.id) || source.historyIds?.includes(tool.id)));
    return parts.some((part) => {
      if (part.type !== "text" && part.type !== "thinking") return false;
      if (source.messageId || part.messageId)
        return !!source.messageId && source.messageId === part.messageId;
      const owner = source.timestamp ?? source.messageId;
      if (!owner) return false;
      // These are the complete keys produced by pushContentPart followed by
      // groupAssistantTurns. Never match prefixes or arbitrary text contents.
      const suffix = part.type === "thinking" ? ":thinking" : ":text:text";
      return part.key === `${owner}:content:${source.contentIndex ?? 0}${suffix}`;
    });
  });
  return owned ? agent : undefined;
}
