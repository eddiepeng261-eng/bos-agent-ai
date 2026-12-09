import { queryOptions, type QueryClient } from "@tanstack/react-query";
import type {
  FileResource,
  WorkspaceFileRead,
} from "../../shared/workspace-files";
import { desktopApi } from "../desktop-api";

// This module exposes reads only. Mutations are direct commands in Workbench.
export function fileQueryOptions(
  command: WorkspaceFileRead,
  permissionKey: string,
) {
  return queryOptions({
    queryKey: [
      "workspace-files",
      command.resource,
      permissionKey,
      command,
    ] as const,
    queryFn: async ({ signal }) => {
      signal.throwIfAborted();
      if (!command.resource.hasWorkspace)
        throw new Error("fileWorkbench.errors.workspaceUnavailable");
      const result = await desktopApi().workspaceFiles(command);
      signal.throwIfAborted();
      if (!result.ok) throw new Error(result.message);
      return result;
    },
    enabled: command.resource.hasWorkspace,
    networkMode: "always",
    retry: false,
    gcTime: 0,
  });
}
export async function refreshFiles(
  client: QueryClient,
  resource: FileResource,
) {
  const queryKey = ["workspace-files", resource];
  await client.cancelQueries({ queryKey });
  await client.invalidateQueries({ queryKey });
}
