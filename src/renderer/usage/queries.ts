import { queryOptions } from "@tanstack/react-query";
import type { UsageRead, UsageResult } from "../../shared/usage";
import { desktopApi } from "../desktop-api";

export function usageQuery(command: UsageRead | null) {
  return queryOptions({
    queryKey: ["usage", command] as const,
    enabled: command !== null,
    queryFn: async ({ signal, client, queryKey }): Promise<UsageResult> => {
      if (!command) throw new Error("Usage snapshot is not ready");
      signal.throwIfAborted();
      const result = await desktopApi().usageRead(command);
      signal.throwIfAborted();
      if (result.type === "snapshot") {
        const previous = client.getQueryData<UsageResult>(queryKey);
        if (previous?.type === "snapshot") {
          // Keep the published view until every visible read of its replacement
          // is cached. Refetch failures then retain the same Query's old view.
          const visible = client.getQueryCache().findAll({
            queryKey: ["usage"],
            type: "active",
          });
          await Promise.all(
            visible.map((query) => {
              const read = query.queryKey[1] as UsageRead | null;
              if (
                !read ||
                !("snapshotId" in read) ||
                read.snapshotId !== previous.id ||
                read.timeZone !== command.timeZone
              )
                return;
              return client.fetchQuery(
                usageQuery({ ...read, snapshotId: result.id }),
              );
            }),
          );
          signal.throwIfAborted();
        }
      }
      return result;
    },
    networkMode: "always",
    retry: false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    gcTime: 30_000,
  });
}

export function shiftDay(day: string, delta: number): string {
  const date = new Date(day);
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}
