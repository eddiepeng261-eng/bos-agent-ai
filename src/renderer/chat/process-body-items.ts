import type { ToolCardView as ToolCard } from "../../shared/agent";
import { isWorkerTaskTool } from "../../shared/workers";
import type { AssistantPart } from "./tool-groups";

export type ProcessActivityPart = Extract<
  AssistantPart,
  { type: "thinking" | "tools" }
>;
export type ProcessBodyItem =
  | { type: "text"; part: Extract<AssistantPart, { type: "text" }> }
  | { type: "agents"; part: Extract<AssistantPart, { type: "agents" }> }
  | { type: "workers"; key: string; tools: ToolCard[] }
  | { type: "activities"; key: string; parts: ProcessActivityPart[] };

/** Text explanations split activity groups while preserving transcript order. */
export function groupProcessBodyItems(
  parts: readonly AssistantPart[],
): ProcessBodyItem[] {
  const items: ProcessBodyItem[] = [];
  let activities: ProcessActivityPart[] = [];
  const flushActivities = () => {
    if (!activities.length) return;
    const first = activities[0]!;
    const key =
      first.key ?? (first.type === "tools" ? first.tools[0]?.id : undefined);
    if (key) items.push({ type: "activities", key, parts: activities });
    activities = [];
  };
  for (const part of parts) {
    if (part.type === "text") {
      flushActivities();
      items.push({ type: "text", part });
    } else if (part.type === "agents") {
      flushActivities();
      items.push({type: "agents", part});
    } else if (part.type === "thinking") activities.push(part);
    else if (part.type === "tools") {
      let ordinary: ToolCard[] = [];
      const flushOrdinary = () => {
        if (ordinary.length) activities.push({type: "tools", key: ordinary[0]!.id, tools: ordinary});
        ordinary = [];
      };
      for (const tool of part.tools) {
        if (isWorkerTaskTool(tool.name)) {
          flushOrdinary();
          flushActivities();
          items.push({type: "workers", key: tool.id, tools: tool.subagentTools?.length ? [...tool.subagentTools] : [tool]});
        } else ordinary.push(tool);
      }
      flushOrdinary();
    }
  }
  flushActivities();
  return items;
}

