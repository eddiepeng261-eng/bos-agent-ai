import type { AssistantPart } from "./tool-groups";
import { isWorkerTaskTool } from "../../shared/workers";

/** Structured child records own lifecycle UI. Keep stored messages and substantive
 * answers intact; omit only standalone dispatch/wait announcements in this view. */
export function withoutAgentLifecycleNarration(
  parts: readonly AssistantPart[],
): AssistantPart[] {
  const hasAgents = parts.some(
    (part) =>
      (part.type === "agents" && part.entries.length > 0) ||
      (part.type === "tools" &&
        part.tools.some((tool) => isWorkerTaskTool(tool.name))),
  );
  if (!hasAgents) return [...parts];
  return parts.flatMap<AssistantPart>((part) => {
    if (part.type !== "text") return [part];
    const text = part.text
      .split(/\n\s*\n/)
      .filter((paragraph) => {
        const line = paragraph.trim();
        if (line.length > 300 || line.includes("\n")) return true;
        const child = /(?:子\s*agent|sub[ -]?agent)/i.test(line);
        const dispatch =
          /^(?:已(?:派出|启动|创建)|(?:I(?:'ve| have)?\s+)?(?:spawned|started|dispatched)\b)/i.test(
            line,
          );
        const waiting =
          /(?:等(?:待)?(?:其|它的)?(?:返回|分析)?结果[。.!！]?|waiting for (?:the |its )?results?[.!]?)$/i.test(
            line,
          );
        return !(child && dispatch && waiting);
      })
      .join("\n\n");
    return text === part.text ? [part] : text.trim() ? [{ ...part, text }] : [];
  });
}

/** Restore structured agent rows at their original transcript positions. */
export function orderedAgentProcess(
  parts: readonly AssistantPart[], process: readonly AssistantPart[], resolved: ReadonlySet<string>,
): AssistantPart[] {
  const included = new Set(process);
  const activityTaskIds = new Set(parts.flatMap(part => part.type === "agents"
    ? part.entries.flatMap(entry => entry.activity && entry.liveTaskId ? [entry.liveTaskId] : []) : []));
  const ordinaryIds = new Set(process.flatMap(part => part.type === "tools" ? part.tools.map(tool => tool.id) : []));
  return parts.flatMap<AssistantPart>(part => {
    if (part.type === "agents") {
      const entries = part.entries.filter(entry => !!entry.activity || !resolved.has(entry.liveTaskId ?? ""));
      return entries.length ? [{...part, key: part.key ?? "agents", entries}] : [];
    }
    if (part.type === "tools") {
      const tools = part.tools.flatMap(tool => {
        if (!isWorkerTaskTool(tool.name)) return ordinaryIds.has(tool.id) ? [tool] : [];
        if (activityTaskIds.has(tool.id)) return [];
        if (!tool.subagentTools?.length) return [tool];
        // SDK history wraps the restored children in the original dispatch call.
        const children = tool.subagentTools.filter(child => !activityTaskIds.has(child.id));
        if (!children.length) return [];
        return children.length === tool.subagentTools.length ? [tool] : [{...tool, subagentTools: children}];
      });
      return tools.length ? [{...part, tools}] : [];
    }
    return included.has(part) ? [part] : [];
  });
}
