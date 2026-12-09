import { infiniteQueryOptions } from "@tanstack/react-query";
import { FILE_TEXT_LIMIT } from "../../shared/workspace-files";
import { SUBAGENT_RESULT_PAGE_BYTES, subagentResultPageSchema, type SubagentResultPage } from "../../shared/subagent-results";
import { desktopApi } from "../desktop-api";

export interface SubagentResultResource {
  readonly rootSessionId: string;
  readonly workflowId: string;
  readonly taskId: string;
  readonly attemptId: string;
  readonly version?: string;
}
type Cursor = { offset: number; direction: "before" | "after"; version?: string };

export function subagentResultQueryOptions(resource: SubagentResultResource) {
  return infiniteQueryOptions({
    queryKey: ["subagent-result", resource] as const,
    // Main resolves the current accepted artifact version on the first read.
    // A file can be finalized after its terminal OMP event; later pages bind
    // to the version returned by that first page.
    initialPageParam: { offset: 0, direction: "after" } as Cursor,
    queryFn: async ({ pageParam, signal }) => {
      signal.throwIfAborted();
      const reply = await desktopApi().orchestration({
        action: "readResult", workflowId: resource.workflowId,
        taskId: resource.taskId, attemptId: resource.attemptId, ...pageParam,
      });
      // Cancellation discards a late IPC result; it does not stop the worker.
      signal.throwIfAborted();
      const page: SubagentResultPage = subagentResultPageSchema.parse(reply.resultBody);
      if (page.kind === "page" && pageParam.version && page.version !== pageParam.version)
        throw new Error("Child result version changed");
      return page;
    },
    getNextPageParam: (page): Cursor | undefined => page.kind === "page" && page.nextOffset !== null
      ? { offset: page.nextOffset, version: page.version, direction: "after" } : undefined,
    getPreviousPageParam: (page): Cursor | undefined => page.kind === "page" && page.offset > 0
      ? { offset: page.offset, version: page.version, direction: "before" } : undefined,
    // Reuse the file viewer's text-memory allowance for the current window.
    // Earlier pages remain readable through fetchPreviousPage after eviction.
    maxPages: FILE_TEXT_LIMIT / SUBAGENT_RESULT_PAGE_BYTES,
    networkMode: "always",
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
}
