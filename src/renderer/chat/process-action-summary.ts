import { workToolActivity } from "./work-activity-summary";

/** Call counts, not claims about unique files, successful results or edits. */
export function summarizeProcessActions(tools: readonly { id: string; name: string }[]) {
  const counts = new Map<ReturnType<typeof workToolActivity>, number>();
  for (const tool of new Map(tools.map(tool => [tool.id, tool])).values()) {
    const kind = workToolActivity(tool.name);
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  return [...counts].map(([kind, count]) => ({ kind, count }));
}
