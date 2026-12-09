import { queryOptions, type QueryClient } from "@tanstack/react-query";
import { desktopApi } from "../desktop-api";
import type { McpSnapshotView } from "../../shared/mcp";

export const mcpSettingsKey = ["settings", "mcp"] as const;
export function mcpSettingsQueryOptions() {
  return queryOptions({
    queryKey: mcpSettingsKey,
    queryFn: async ({ signal }): Promise<McpSnapshotView> => {
      const result = await desktopApi().agent({ action: "mcpConfig" });
      signal.throwIfAborted();
      if (!result.mcp) throw new Error("MCP configuration unavailable");
      return result.mcp;
    },
    networkMode: "always",
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
}

export async function refreshMcpSettings(client: QueryClient): Promise<void> {
  // Cancels old Query results, not the underlying IPC operation.
  await client.cancelQueries({ queryKey: mcpSettingsKey });
  await client.invalidateQueries({ queryKey: mcpSettingsKey });
}
