import { useRef } from "react";
import type { ChatItem } from "./assistant-turns";

/** Preserve positional user keys when an SDK page is prepended. Confirmation
 * still replaces the optimistic user at the same position. */
export function useChatRowOffset(viewKey: string, before: string | undefined, items: ChatItem[]): number {
  const previous = useRef({viewKey, before, offset: 0, firstUser: "", index: -1});
  const last = previous.current;
  let offset = last.viewKey === viewKey ? last.offset : 0;
  if (last.viewKey === viewKey && before !== last.before && last.firstUser) {
    const index = items.findIndex(item => item.key === last.firstUser);
    if (index >= 0) offset += index - last.index;
  }
  const index = items.findIndex(item => item.type === "message" && item.kind === "user");
  previous.current = {viewKey, before, offset, firstUser: items[index]?.key ?? "", index};
  return offset;
}
