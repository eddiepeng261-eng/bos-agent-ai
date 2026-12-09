import { createHash } from "node:crypto";
import type { AgentState, TurnPart } from "../../shared/agent";
import type { HistoryEntry } from "../../shared/workspace";

/** Correlate SDK projection with this session's observed run, never by display text alone. */
export function associateRuntimeProcess(
  entries: HistoryEntry[],
  runId: string,
  generation: number | undefined,
  parents: ReadonlySet<string>,
  state: Pick<AgentState, "turnParts" | "tools">,
): HistoryEntry[] {
  const parts = state.turnParts.filter((part): part is Extract<TurnPart, { type: "text" }> => part.type === "text");
  const owns = (entry: HistoryEntry) => {
    const reply = entry.sdkResponseId && entry.sdkReplyTo && parents.has(entry.sdkReplyTo) && parts.some(part => part.messageId === entry.sdkResponseId);
    return !!entry.sdkTurnId && (entry.sdkRunId === runId || (entry.sdkRunId === undefined && !!reply));
  };
  const aliases = new Map<string, Map<string, string>>();
  const toolRows = new Map<string, string>();
  for (const entry of entries) {
    if (!owns(entry) || !entry.tool || !entry.sdkToolCallId) continue;
    const turn = entry.sdkTurnId!;
    let ids = aliases.get(turn);
    if (!ids) {
      ids = new Map();
      for (const tool of state.tools) {
        ids.set(tool.id, tool.id);
        ids.set("tool:" + createHash("sha256").update(turn).update("\0").update(tool.id).digest("hex"), tool.id);
      }
      aliases.set(turn, ids);
    }
    const tool = ids.get(entry.sdkToolCallId);
    if (tool) toolRows.set(entry.tool.id, tool);
  }
  return entries.map(entry => {
    if (!owns(entry)) return entry;
    const tool = entry.tool ? toolRows.get(entry.tool.id) : undefined;
    const turnParts = entry.turnParts?.map((part): TurnPart => {
      if (part.type === "tools") return part;
      const source = part.messageId ? parts.find(source => source.messageId === part.messageId && source.text === part.text && source.thinking === part.thinking) : undefined;
      return source ? { ...part, messageKey: source.messageKey } : part;
    });
    return {
      ...entry,
      sdkRunId: runId,
      runtimeGeneration: generation,
      ...(tool ? { toolCallIds: [tool] } : {}),
      ...(turnParts ? { turnParts } : {}),
    };
  });
}
