import type { HistoryEntry } from "../../shared/workspace";

export function historyResult(tree: HistoryEntry[], unavailable: boolean) {
  const firstMessage = tree.find(row => row.kind === "user")?.text ?? "";
  return {
    history: {tree, branch: tree, leafId: tree.at(-1)?.id ?? null, messageCount: tree.length, firstMessage},
    summary: {messageCount: tree.length, firstMessage, lastMessageAt: tree.at(-1)?.timestamp ?? null},
    unavailable,
  };
}
