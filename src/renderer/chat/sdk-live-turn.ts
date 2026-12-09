import type { AgentStateView, TurnPartView } from "../../shared/agent";
import type { HistoryEntry } from "../../shared/workspace";

export function resolveSdkLiveHistory(messages: HistoryEntry[], generation: number | undefined) {
  const marked = messages.find(entry => entry.kind === "user" && entry.sdkActiveReplyParent);
  if (generation === undefined || marked?.runtimeGeneration === undefined || marked.runtimeGeneration === generation)
    return { history: messages, awaitingParent: false };

  // The history snapshot and the live run can advance separately. Keep an
  // unversioned parent for same-run steering, but discard a proven stale one.
  const origin = messages.find(entry => entry.kind === "user" && entry.runtimeGeneration === generation);
  if (!origin) return { history: messages, awaitingParent: true };
  return {
    history: messages.map(entry => {
      if (entry === marked) return { ...entry, sdkActiveReplyParent: undefined };
      if (entry === origin) return { ...entry, sdkActiveReplyParent: true as const };
      return entry;
    }),
    awaitingParent: false,
  };
}

/** An SDK snapshot can still hide the old reply when the new run starts. */
export function retainSdkReplyDuringHandoff(
  messages: HistoryEntry[],
  agent: Pick<AgentStateView, "carryoverParts" | "carryoverRun" | "generation">,
): void {
  const run = agent.carryoverRun;
  if (!run || run.generation + 1 !== agent.generation) return;
  const index = messages.findIndex(entry => entry.kind === "user" &&
    entry.sdkActiveReplyParent && entry.runtimeGeneration === run.generation);
  const parent = messages[index];
  if (!parent || messages.some(entry => entry.kind === "assistant" &&
    entry.sdkReplyTo === parent.id && (entry.text.trim() || entry.stopped))) return;

  const turnParts = agent.carryoverParts.filter(
    (part): part is Extract<TurnPartView, { type: "text" }> =>
      part.type === "text" && !!part.text.trim(),
  );
  if (!turnParts.length) return;
  const text = turnParts.map(part => part.text).join("");
  messages.splice(index + 1, 0, {
    id: `sdk-handoff:${parent.id}`, parentId: parent.id, sdkReplyTo: parent.id,
    kind: "assistant", depth: parent.depth + 1, text, label: text,
    timestamp: turnParts.at(-1)?.timestamp ?? "", turnParts, stopped: run.stopped,
  });
}

/** During an incomplete SDK handoff, keep one ordered runtime transcript, not two partial copies. */
export function prepareSdkLiveTurn(messages: HistoryEntry[], generation: number | undefined, parts: readonly TurnPartView[]) {
  if (generation === undefined || !parts.length) return null;
  const owned = messages.filter(entry => entry.runtimeGeneration === generation && entry.sdkRunId);
  const origin = messages.find(entry => entry.kind === "user" && entry.runtimeGeneration === generation);
  if (!owned.length && !origin) return null;
  const turns = new Set(owned.map(entry => entry.sdkTurnId));
  const artifacts = new Map<string, Pick<HistoryEntry, "sdkAttachments" | "resourceDelivery">>();
  const bodies = new Map<string, { text: string; complete: boolean }>();
  const slicedMessages = new Set(owned.flatMap(entry => (entry.turnParts ?? []).flatMap(part =>
    part.type === "text" && part.messageId && part.activitySliceId ? [part.messageId] : [])));
  const bodyKey = (part: Extract<TurnPartView, {type: "text"}>) =>
    part.activitySliceId ? JSON.stringify([part.messageId, part.contentIndex, part.activitySliceId]) : part.messageId!;
  for (const entry of owned) {
    for (const part of entry.turnParts ?? [])
      if (part.type === "text" && part.messageId && (part.text || !part.thinking))
        bodies.set(bodyKey(part), { text: part.text, complete: entry.processState === "completed" });
    if (!entry.turnParts?.length && entry.sdkResponseId) bodies.set(entry.sdkResponseId, { text: entry.text, complete: false });
    if (!entry.sdkAttachments?.length && !entry.resourceDelivery) continue;
    const response = entry.sdkResponseId ?? entry.sdkResponseIds?.at(-1);
    if (response) artifacts.set(response, { sdkAttachments: entry.sdkAttachments, resourceDelivery: entry.resourceDelivery });
  }
  return {
    messages: messages.filter(entry => !owned.includes(entry) && !(entry.sdkTurnId && turns.has(entry.sdkTurnId))),
    pendingParent: origin ? messages.find(entry => entry.kind === "user" && entry.sdkActiveReplyParent && entry.id !== origin.id && !entry.messageKey) : undefined,
    artifacts,
    part(part: TurnPartView): TurnPartView {
      // A persisted suffix is not a replacement for the complete native body.
      // Keep runtime content until coverage proves the whole operation persisted.
      const body = part.type === "text" && part.messageId && part.text &&
        (part.activitySliceId || !slicedMessages.has(part.messageId)) ? bodies.get(bodyKey(part)) : undefined;
      return body && part.type === "text" && (body.complete || !part.text.startsWith(body.text))
        ? { ...part, text: body.text } : part;
    },
  };
}
