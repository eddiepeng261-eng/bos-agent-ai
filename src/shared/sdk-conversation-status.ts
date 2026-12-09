import { z } from "zod";

export const sdkDisplayStatusSchema = z.enum([
  "preparing",
  "running",
  "needsInput",
  "failed",
  "done",
  "stopped",
]);
export type SdkDisplayStatus = z.infer<typeof sdkDisplayStatusSchema>;

export function sdkConversationIsActive(status: SdkDisplayStatus | null): boolean {
  return status === "preparing" || status === "running" || status === "needsInput";
}

/** SDK ext is extensible. Unknown/malformed display values are not success. */
export function sdkConversationStatus(ext: unknown): SdkDisplayStatus | null {
  if (!ext || typeof ext !== "object" || !("runtime" in ext)) return null;
  const runtime = ext.runtime;
  if (!runtime || typeof runtime !== "object") return null;
  if ("display_status" in runtime) {
    const parsed = sdkDisplayStatusSchema.safeParse(runtime.display_status);
    if (parsed.data === "running" && "preparing" in runtime && runtime.preparing === true)
      return "preparing";
    return parsed.success ? parsed.data : null;
  }
  const status = "run_status" in runtime ? runtime.run_status : undefined;
  return status === 1
    ? "running"
    : status === 2
      ? "done"
      : status === 3
        ? "stopped"
        : status === 4
          ? "failed"
          : null;
}

export function sdkConversationUnread(feed: { mark_unread?: number }): boolean {
  return feed.mark_unread === 1;
}
