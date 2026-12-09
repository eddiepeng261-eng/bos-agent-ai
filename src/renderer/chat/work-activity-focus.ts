import { isWorkerTaskTool } from "../../shared/workers";
import type { AssistantPart } from "./tool-groups";

export type WorkActivityFocus =
  | { kind: "tool"; id: string }
  | { kind: "thinking"; key: string }
  | null;

/** A derived presentation target, not another owner of execution state. */
export function workActivityFocus(
  parts: readonly AssistantPart[],
  active: boolean,
  hasRunningTools: boolean,
): WorkActivityFocus {
  if (!active) return null;
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i]!;
    if (part.type !== "tools") continue;
    for (let j = part.tools.length - 1; j >= 0; j--) {
      const tool = part.tools[j]!;
      if (tool.status === "running") return { kind: "tool", id: tool.id };
    }
  }
  // Image/worker tools own their existing presentation; do not revive old thinking.
  if (hasRunningTools) return null;
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i]!;
    if (part.type === "thinking" && part.active)
      return { kind: "thinking", key: part.key };
  }
  return null;
}

/** Delegated Task calls render as the agent row, so they must not keep the
 * answer inside the folded tool process. */
export function withoutWorkerToolParts(
  parts: readonly AssistantPart[],
): AssistantPart[] {
  const visible: AssistantPart[] = [];
  for (const part of parts) {
    if (part.type !== "tools") {
      visible.push(part);
      continue;
    }
    const tools = part.tools.filter((tool) => !isWorkerTaskTool(tool.name));
    if (!tools.length) continue;
    visible.push(
      tools.length === part.tools.length ? part : { ...part, tools },
    );
  }
  return visible;
}
