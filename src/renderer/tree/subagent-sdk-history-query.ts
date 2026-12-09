import { useEffect } from "react";
import { infiniteQueryOptions, useQueryClient } from "@tanstack/react-query";
import { MAX_ROUND_BYTES, MAX_ROUND_RECORDS, subagentRecordBytes } from "../../shared/subagent-history-projection";
import {
  subagentSdkRoundBodySchema,
  type SubagentSdkRoundBody,
  type SdkSubagentEntryLocator,
} from "../../shared/subagent-sdk-history";
import { desktopApi } from "../desktop-api";

export type SubagentSdkRoundResource = {readonly rootSessionId: string; readonly entry: Readonly<SdkSubagentEntryLocator>};

export function subagentSdkRoundQueryOptions(resource: SubagentSdkRoundResource) {
  // Main-turn lifecycle rows are two views of the same SDK child resource.
  const entry = {...resource.entry};
  delete entry.activity;
  const roundResource = {...resource, entry};
  return infiniteQueryOptions({
    queryKey: ["subagent-sdk-round", resource.rootSessionId, roundResource] as const,
    initialPageParam: null as Extract<SubagentSdkRoundBody, {kind: "page"}>["anchor"] | null,
    queryFn: async ({ signal, pageParam }): Promise<SubagentSdkRoundBody> => {
      signal.throwIfAborted();
      const reply = await desktopApi().orchestration({
        action: "readSdkRound",
        sessionId: roundResource.rootSessionId,
        entry: roundResource.entry,
        ...(pageParam ? {before: pageParam} : {}),
      });
      // Cancellation discards a late IPC result; it does not stop the worker.
      signal.throwIfAborted();
      return subagentSdkRoundBodySchema.parse(reply.sdkRoundBody);
    },
    // The merged pages are re-projected in one pass, so paging stops before the
    // projection bound; an over-bound round is reported as incomplete instead.
    getNextPageParam: (last, pages) => {
      if ((last.kind !== "page" && last.kind !== "messages") || !last.hasMoreBefore || pages.length >= 64) return;
      const records = pages.flatMap(page => page.kind === "page" ? page.records : []);
      if (records.length >= MAX_ROUND_RECORDS ||
          records.reduce((bytes, record) => bytes + subagentRecordBytes(record), 0) >= MAX_ROUND_BYTES) return;
      return last.anchor;
    },
    // A local SDK read must not be blocked by browser offline state; this does
    // not promise the cloud history has fully synced.
    networkMode: "always",
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
}


export function useSubagentSdkRoundInvalidation(rootSessionId: string, enabled: boolean): void {
  const client = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    return desktopApi().subscribe(event => {
      if (event.type === "subagentHistoryChanged" && event.sessionId === rootSessionId) {
        // Discard an in-flight snapshot before marking it stale, including
        // when the group was collapsed while its first read was pending.
        void client.cancelQueries({queryKey: ["subagent-sdk-round", rootSessionId]});
        void client.invalidateQueries({queryKey: ["subagent-sdk-round", rootSessionId]});
      }
    });
  }, [client, enabled, rootSessionId]);
}
