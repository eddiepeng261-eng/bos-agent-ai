import { queryOptions } from "@tanstack/react-query";
import type { DesktopBridge } from "../../shared/protocol";
import type { ConversationSearchResponse } from "../../shared/conversation-search";

export const conversationSearchQueryKeys = {
  all: ["conversation-search"] as const,
  query: (query: string) => [...conversationSearchQueryKeys.all, query] as const,
};

type ConversationSearchReads = Pick<DesktopBridge, "searchConversations" | "cancelConversationSearch">;

export function conversationSearchQueryOptions(
  reads: ConversationSearchReads,
  query: string,
  enabled: boolean,
) {
  const normalizedQuery = query.trim();
  return queryOptions({
    queryKey: conversationSearchQueryKeys.query(normalizedQuery),
    queryFn: async ({ signal }): Promise<ConversationSearchResponse> => {
      const requestId = crypto.randomUUID();
      const cancel = () => { void reads.cancelConversationSearch(requestId).catch(() => undefined); };
      signal.throwIfAborted();
      signal.addEventListener("abort", cancel, { once: true });
      try {
        return await reads.searchConversations({ query: normalizedQuery, requestId });
      } finally {
        signal.removeEventListener("abort", cancel);
      }
    },
    enabled: enabled && normalizedQuery.length > 0,
    staleTime: 0,
    gcTime: 30_000,
    networkMode: "always",
    retry: false,
  });
}
