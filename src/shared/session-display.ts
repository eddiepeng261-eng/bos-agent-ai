import type { SessionSummary } from "./workspace";

export function sessionTitle(item: SessionSummary, project: string): string {
  // 用户显式重命名过的会话以自定义名称优先；其余沿用首条消息。
  if (item.renamed && item.name.trim()) return item.name;
  const first = item.firstMessage.trim();
  if (first) return first;
  if (item.name.trim() && item.name !== project) return item.name;
  return "新对话";
}

/** Worker-generated placeholder names are data, not UI strings: the worker
 * writes them once and never rewrites history. The renderer replaces them
 * with localized labels at display time. */
export const GENERATED_SESSION_NAMES = {
  chat: "__bosagent_untitled_chat__",
  newChat: "新会话",
  unnamed: "未命名会话",
  newBranch: "新分支",
  noMessages: "(no messages)",
  removedSource: "已移除的会话",
} as const;

export type SessionDisplayLabels = {
  /** Renderer-side untitled placeholder for never-named sessions. */
  untitled: string;
  newChat: string;
  unnamed: string;
  newBranch: string;
  removedSource: string;
};

function localizeSessionName(
  name: string,
  labels: SessionDisplayLabels,
): string {
  if (
    name === GENERATED_SESSION_NAMES.newChat ||
    name === GENERATED_SESSION_NAMES.chat ||
    name === "新聊天"
  )
    return labels.newChat;
  if (name === GENERATED_SESSION_NAMES.unnamed) return labels.unnamed;
  if (name === GENERATED_SESSION_NAMES.newBranch) return labels.newBranch;
  if (name === GENERATED_SESSION_NAMES.removedSource)
    return labels.removedSource;
  return name;
}

/** Display title for a session row: mirrors sessionTitle's branches, then
 * localizes only worker-generated placeholders. User-renamed names and real
 * first-message content always pass through untouched. */
export function sessionDisplayTitle(
  item: Pick<SessionSummary, "name" | "firstMessage" | "renamed">,
  project: string,
  labels: SessionDisplayLabels,
  pendingFirstMessage?: string,
): string {
  if (item.renamed && item.name.trim()) return item.name;
  const first = item.firstMessage.trim() || pendingFirstMessage?.trim() || "";
  if (first)
    return first === GENERATED_SESSION_NAMES.noMessages
      ? labels.untitled
      : first;
  if (item.name.trim() && item.name !== project)
    return localizeSessionName(item.name, labels);
  return labels.untitled;
}

/** Display label for a session's source (delegation origin) name. */
export function displaySourceName(
  name: string | null | undefined,
  labels: Pick<SessionDisplayLabels, "removedSource">,
): string {
  if (!name) return "";
  if (name === GENERATED_SESSION_NAMES.removedSource)
    return labels.removedSource;
  return name;
}
