import type { HistoryEntry } from "../../shared/workspace";
import type { TurnPartView as TurnPart } from "../../shared/agent";

function lastUserIndex(messages: HistoryEntry[]): number {
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index].kind === "user") return index;
  }
  return -1;
}
function isEmptyAssistant(entry: HistoryEntry): boolean {
  return (
    entry.kind === "assistant" &&
    !entry.text.trim() &&
    !(entry.thinking ?? "").trim()
  );
}

/** SDK process rows contain several native response parts. Compare those
 * sources, rather than comparing the entire aggregated answer to one part. */
type TextPart = Extract<TurnPart, { type: "text" }>;
type CoverageEntry = HistoryEntry & { coveragePart?: TextPart };
function coverageEntries(messages: HistoryEntry[], live: readonly TurnPart[]): CoverageEntry[] {
  const entries: CoverageEntry[] = messages.flatMap((entry) =>
    entry.kind === "assistant" && entry.sdkTurnId && entry.turnParts?.length
      ? entry.turnParts.flatMap((part) =>
          part.type === "text"
            ? [
                {
                  ...entry,
                  text: part.text,
                  thinking: part.thinking,
                  messageKey: part.messageKey ?? entry.messageKey,
                  sdkResponseId: part.messageId ?? entry.sdkResponseId,
                  turnParts: undefined,
                  coveragePart: part,
                },
              ]
            : [],
        )
      : [entry],
  );
  // History can split one native operation around lifecycle rows. Reassemble
  // only for an unsliced runtime consumer, never across native operations/scopes.
  const groups = new Map<string, CoverageEntry[]>();
  const slicedNativeIds = new Set(live.flatMap(part =>
    part.type === "text" && part.activitySliceId ? [part.messageId] : []));
  for (const entry of entries) {
    const part = entry.coveragePart;
    if (!part || part.contentIndex === undefined) continue;
    const key = JSON.stringify([entry.sdkTurnId, entry.sdkRunId, entry.sdkReplyTo,
      entry.sdkThreadId, part.messageId, part.contentIndex, !!part.thinking]);
    const group = groups.get(key) ?? [];
    group.push(entry);
    groups.set(key, group);
  }
  const replacements = new Map<CoverageEntry, CoverageEntry>();
  const consumed = new Set<CoverageEntry>();
  for (const group of groups.values()) {
    const first = group[0]!;
    const part = first.coveragePart!;
    if (!group.some(entry => entry.coveragePart!.activitySliceId) ||
        slicedNativeIds.has(part.messageId)) continue;
    const sliceIds = group.map(entry => entry.coveragePart!.activitySliceId);
    if (new Set(sliceIds).size !== group.length) continue;
    const text = group.map(entry => entry.text).join("");
    const thinking = group.map(entry => entry.thinking ?? "").join("");
    replacements.set(first, {...first, text, thinking, coveragePart: {...part, text, thinking, activitySliceId: undefined}});
    for (const entry of group.slice(1)) consumed.add(entry);
  }
  return entries.filter(entry => !consumed.has(entry)).map(entry => replacements.get(entry) ?? entry);
}

function assistantMatchesPart(
  entry: CoverageEntry,
  part: Extract<TurnPart, { type: "text" }>,
): boolean {
  const source = entry.coveragePart;
  if (part.activitySliceId && !source) return false;
  if (source && (source.activitySliceId !== part.activitySliceId ||
      ((source.activitySliceId || part.activitySliceId) && source.contentIndex !== part.contentIndex))) return false;
  return (
    entry.kind === "assistant" &&
    !isEmptyAssistant(entry) &&
    (!(part.messageId && entry.sdkResponseId) ||
      part.messageId === entry.sdkResponseId) &&
    (!(part.messageKey && entry.messageKey) || entry.messageKey === part.messageKey) &&
    (Boolean(!source && part.messageKey && entry.messageKey) ||
      entry.text === part.text && (entry.thinking ?? "") === part.thinking)
  );
}

function historyHasTool(
  messages: HistoryEntry[],
  id: string,
  parent?: string,
): boolean {
  return messages.some(
    (entry) =>
      (id.startsWith("activity:") && entry.sdkSubagent?.activity?.recordId === id.slice(9) && (!parent || entry.sdkReplyTo === parent)) ||
      entry.tool?.id === id ||
      entry.toolCallIds?.includes(id) ||
      (entry.sdkToolCallId === id && (!parent || entry.sdkReplyTo === parent)),
  );
}

/** How many leading live parts already exist in persisted history. Users that
 * arrive mid-run (steer / followUp) are skipped so the match is not limited
 * to the tail after the last user message. */
export function coveredTurnPartCount(
  input: HistoryEntry[],
  turnParts: readonly TurnPart[],
): number {
  const messages = coverageEntries(input, turnParts);
  let messageIndex = 0;
  let covered = 0;
  let anchored = false;
  let lastMatched: CoverageEntry | undefined;
  const latestUserIndex = lastUserIndex(messages);
  const activeParent = messages.find(
    (entry) => entry.kind === "user" && entry.sdkActiveReplyParent,
  )?.id;
  const nextMatchingAssistant = (
    part: Extract<TurnPart, { type: "text" }>,
  ): HistoryEntry | undefined => {
    if (part.messageKey && lastMatched?.messageKey === part.messageKey &&
        !lastMatched.coveragePart && !part.activitySliceId)
      return lastMatched;
    while (messageIndex < messages.length) {
      const index = messageIndex++;
      const entry = messages[index];
      if (entry?.kind !== "assistant" || isEmptyAssistant(entry)) continue;
      const correlated = Boolean(
        (part.messageKey && entry.messageKey) ||
          (part.messageId &&
            entry.sdkResponseId &&
            (activeParent
              ? entry.sdkReplyTo === activeParent
              : index > latestUserIndex)),
      );
      if (
        activeParent &&
        entry.sdkReplyTo &&
        entry.sdkReplyTo !== activeParent &&
        !(part.messageKey && entry.messageKey)
      )
        continue;
      if (!correlated && index <= latestUserIndex) continue;
      if (assistantMatchesPart(entry, part)) {
        anchored = true;
        lastMatched = entry;
        return entry;
      }
      // Providers can persist the final text without live thinking metadata.
      // Text is only a fallback inside the current user turn. RPC counters
      // cannot be compared to persisted entry IDs.
      if (
        !correlated &&
        !part.activitySliceId && !entry.coveragePart &&
        latestUserIndex >= 0 &&
        messageIndex - 1 > latestUserIndex &&
        !!part.text.trim() &&
        entry.text === part.text
      ) {
        anchored = true;
        lastMatched = entry;
        return entry;
      }
      // turnParts only describe the current run. Before its first assistant
      // message, older persisted turns are unrelated and must be skipped.
      // Once anchored, however, a different assistant means this prefix is
      // not fully persisted yet.
      if (anchored) return undefined;
    }
    return undefined;
  };
  for (const part of turnParts) {
    if (part.type === "text") {
      if (!part.text.trim() && !part.thinking.trim()) {
        covered++;
        continue;
      }
      if (!nextMatchingAssistant(part)) return covered;
      covered++;
      continue;
    }
    const historyIds = part.historyIds ?? part.ids;
    const parent =
      lastMatched?.sdkReplyTo ??
      messages.find((entry) => entry.sdkActiveReplyParent)?.id ??
      messages[latestUserIndex]?.id;
    if (!historyIds.every((id) => historyHasTool(input, id, parent)))
      return covered;
    covered++;
  }
  return covered;
}
