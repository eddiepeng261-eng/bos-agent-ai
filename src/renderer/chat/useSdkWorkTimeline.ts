import { useEffect, useRef, useState } from "react";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import type { SdkWorkTimelineMarker, SdkWorkTimelineRead } from "../../shared/sdk-work-timeline";
import type { SessionView } from "../../shared/workspace";

export function useSdkWorkTimeline(
  read: SdkWorkTimelineRead,
  session: SessionView | null,
  onError?: (error: unknown) => void,
) {
  const sessionId = session?.summary.id ?? "";
  const scope = session?.previewId ? "" : session?.sdkHistoryScope ?? "";
  const version = session?.sdkTimelineRevision ?? 0;
  const identity = `${sessionId}:${scope}:${version}`;
  const current = useRef(identity);
  current.current = identity;
  const revision = useRef(0);
  useEffect(() => () => { revision.current++; }, []);
  const [selected, setSelected] = useState<{identity: string; id: string; position: number} | null>(null);
  const selection = selected?.identity === identity ? selected : null;
  const queryClient = useQueryClient();
  const index = useQuery(queryOptions({
    queryKey: ["sdk-work-timeline", sessionId, scope, "index", version],
    enabled: !!scope && !!session?.sdkHistoryBefore,
    staleTime: Infinity,
    gcTime: 30_000,
    networkMode: "always",
    queryFn: async () => {
      const result = await read({action: "index", sessionId, scope, version});
      if (result.kind !== "index") throw new Error("SDK timeline index is unavailable");
      return result.markers;
    },
  }));
  function targetOptions(id: string, position: number, enabled = true) {
    return queryOptions({
      queryKey: ["sdk-work-timeline", sessionId, scope, "around", version, id, position],
      enabled,
      staleTime: Infinity,
      gcTime: 1_000,
      networkMode: "always",
      queryFn: async () => {
        const result = await read({action: "around", sessionId, scope, version, target: {id, position}});
        if (result.kind !== "page") throw new Error("SDK timeline page is unavailable");
        return result.entries;
      },
    });
  }
  const page = useQuery(targetOptions(selection?.id ?? "", selection?.position ?? 0, !!selection));
  function cancel() { revision.current++; }
  function reset() {
    cancel();
    setSelected(null);
  }
  async function open(marker: SdkWorkTimelineMarker) {
    if (!scope || marker.position === null) return;
    const attempt = ++revision.current;
    const stillSelected = () => current.current === identity && revision.current === attempt;
    try {
      await queryClient.fetchQuery(targetOptions(marker.id, marker.position));
      if (stillSelected()) setSelected({identity, id: marker.id, position: marker.position});
    } catch (error) {
      if (stillSelected()) onError?.(error);
    }
  }
  return {
    markers: session?.sdkHistoryBefore || selection ? index.data : undefined,
    active: selection && page.data ? {id: selection.id, entries: page.data} : null,
    open,
    cancel,
    reset,
  };
}
