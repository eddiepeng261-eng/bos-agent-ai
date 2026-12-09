import type { HistoryEntry } from "../../shared/workspace";
import type { SdkRuntimeResult } from "../../shared/sdk-runtime-result";

/** Only an exact SDK execution identity can establish that missing terminal records are stale. */
export function markSettledProcessIncomplete(
  entries: HistoryEntry[],
  result: SdkRuntimeResult | undefined,
  liveRunId?: string | null,
): HistoryEntry[] {
  if (!result?.executionId || result.executionId === liveRunId ||
      !["done", "failed", "stopped"].includes(result.status)) return entries;
  return entries.map(entry => entry.kind === "assistant" &&
    entry.sdkRunId === result.executionId && entry.processState !== undefined &&
    !["completed", "failed", "stopped", "interrupted"].includes(entry.processState)
    ? {...entry, processIncomplete: true, processState: "unknown" as const}
    : entry);
}
