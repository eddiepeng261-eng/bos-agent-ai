import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { isGenerateImageToolCard } from "../../shared/generated-image";
import type { HistoryEntry } from "../../shared/workspace";
import {
  generatedImageRefs,
  generateImageDetails,
} from "../omp/generated-image";
import { readOmpProductRawEntries } from "../omp/history-records";
import type { LocalResourceSync } from "./local-resource-sync";

/** SDK owns visible membership; the native journal supplies only exact image identities.
 * Both sides already persist the call identity, so links survive restart without a second store. */
export async function enrichGeneratedImageHistory(
  sessionRoot: string,
  sessionId: string,
  entries: HistoryEntry[],
  options: {
    deliveries?: Pick<LocalResourceSync, "generatedImageDeliveries">;
    feed: string;
    live?: { parent: string; callIds: string[] };
  },
): Promise<{ tree: HistoryEntry[]; unavailable: boolean }> {
  const tools = entries.filter(
    (entry) =>
      entry.tool &&
      entry.sdkToolCallId &&
      entry.sdkTurnId &&
      isGenerateImageToolCard(entry.tool),
  );
  const live =
    options.live &&
    entries.some(
      (entry) => entry.kind === "user" && entry.id === options.live!.parent,
    )
      ? options.live
      : undefined;
  if (!tools.length && !live?.callIds.length)
    return { tree: entries, unavailable: false };
  const delivered =
    (await options.deliveries?.generatedImageDeliveries(
      sessionId,
      options.feed,
    )) ?? new Set<string>();
  let rawEntries: Record<string, unknown>[];
  try {
    ({ rawEntries } = await readOmpProductRawEntries(sessionRoot, sessionId));
  } catch {
    return { tree: entries, unavailable: true };
  }
  const sources = new Map<
    string,
    { entryId: string; message: Record<string, unknown> } | null
  >();
  for (const entry of rawEntries) {
    const message = entry.message as Record<string, unknown> | undefined;
    if (
      !message ||
      message.isError ||
      !generateImageDetails(message) ||
      typeof message.toolCallId !== "string"
    )
      continue;
    const key = message.toolCallId;
    sources.set(
      key,
      sources.has(key) ? null : { entryId: entry.id as string, message },
    );
  }
  const blobs = [
    join(sessionRoot, sessionId, "runtime", "config", "blobs"),
    join(dirname(sessionRoot), "config", "blobs"),
  ];
  const updates = new Map<HistoryEntry, HistoryEntry>();
  for (const entry of tools) {
    const matches = [...sources].filter(
      ([callId, source]) =>
        source &&
        (entry.sdkToolCallId === callId ||
          entry.sdkToolCallId ===
            "tool:" +
              createHash("sha256")
                .update(entry.sdkTurnId!)
                .update("\0")
                .update(callId)
                .digest("hex")),
    );
    if (matches.length !== 1) continue;
    const source = matches[0][1]!;
    const images = generatedImageRefs(source.message, blobs)
      .filter((image) => !delivered.has(`${source.entryId}:${image.index}`))
      .map((image) => ({ ...image, entryId: source.entryId }));
    if (images.length)
      updates.set(entry, { ...entry, generatedImages: images });
  }
  const result = entries.map((entry) => updates.get(entry) ?? entry);
  for (const callId of live?.callIds ?? []) {
    const source = sources.get(callId);
    if (!source) continue;
    const images = generatedImageRefs(source.message, blobs)
      .filter((image) => !delivered.has(`${source.entryId}:${image.index}`))
      .map((image) => ({ ...image, entryId: source.entryId }));
    if (!images.length) continue;
    result.push({
      id: `generated:${source.entryId}`,
      parentId: live!.parent,
      kind: "toolResult",
      text: "",
      label: "generate_image",
      sdkReplyTo: live!.parent,
      generatedImages: images,
      timestamp: "",
      depth: 0,
      tool: {
        id: callId,
        name: "generate_image",
        args: "",
        output: "",
        status: "done",
        startedAt: 0,
        elapsedMs: 0,
      },
    });
  }
  return { tree: result, unavailable: false };
}
