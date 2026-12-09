import type { ToolCardView } from "../../shared/agent";
import type { AssistantPart } from "./transcript-types";

/** SDK history may split each call into its own part. Join only adjacent tool
 * parts for display, before filtering hidden prose/thinking/agent boundaries.
 * Tool objects, order and the source transcript remain unchanged. */
export function coalesceProcessToolParts(
  parts: readonly AssistantPart[],
  sourceParts: readonly AssistantPart[] = parts,
): AssistantPart[] {
  // Replies and agent rows can render elsewhere in Work. Their original
  // positions still prevent joins, including a Task removed from a tool part.
  const nextId = new Map<string, string>();
  let lastId: string | undefined;
  for (const part of sourceParts) {
    if (part.type !== "tools" || !part.tools.length) { lastId = undefined; continue; }
    for (const tool of part.tools) {
      if (lastId) nextId.set(lastId, tool.id);
      lastId = tool.id;
    }
  }
  const visible: AssistantPart[] = [];
  for (const part of parts) {
    if (part.type !== "tools" || !part.tools.length) { visible.push(part); continue; }
    for (const tool of part.tools) {
      const previous = visible.at(-1);
      const previousId = previous?.type === "tools" ? previous.tools.at(-1)?.id : undefined;
      if (previousId && nextId.get(previousId) === tool.id && previous?.type === "tools") {
        visible[visible.length - 1] = { ...previous, tools: [...previous.tools, tool] };
      } else visible.push({ ...part, key: tool.id, tools: [tool] });
    }
  }
  return visible;
}

/** Presentation-only runs; exceptional calls and action changes retain their order. */
export function groupProcessTools(
  tools: readonly ToolCardView[],
  independentIds: ReadonlySet<string> = new Set(),
): ToolCardView[][] {
  const groups: ToolCardView[][] = [];
  for (const tool of tools) {
    const last = groups.at(-1);
    if (
      !independentIds.has(tool.id) &&
      !independentIds.has(last?.[0]?.id ?? "") &&
      tool.status === "done" &&
      last?.[0]?.status === "done" &&
      last[0].name === tool.name
    )
      last.push(tool);
    else groups.push([tool]);
  }
  return groups;
}

/** Leave queries and prose alone; the full path remains in tool arguments. */
export function compactProcessPath(value: string): string {
  if (!/^(?:\/|[A-Za-z]:[\\/])/.test(value) || /[\r\n]/.test(value))
    return value;
  const parts = value.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts.at(-1) || value;
}
