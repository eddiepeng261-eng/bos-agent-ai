import type { ChatSource, ChatBlock, AssistantPart } from "./transcript-types";
export type { ChatSource, ChatBlock, AssistantPart } from "./transcript-types";
import { submissionBranchStart } from "./submission-boundary";
import { coveredTurnPartCount } from "./turn-coverage";
export { coveredTurnPartCount } from "./turn-coverage";
import { type ChatItem } from "./assistant-turns";
export { groupAssistantTurns, chatItemDomKey, type ChatItem } from "./assistant-turns";
export { formatElapsed, formatTurnElapsed, processSummaryLabel, shouldShowNoVisibleReply, thinkingPreview, type TurnElapsedFormat } from "./conversation-presentation";
import {
  sameBy,
  sameToolCard,
  type AgentStateView as AgentState,
  type ToolCardView as ToolCard,
  type TurnPartView as TurnPart,
} from "../../shared/agent";
import type { FileAttachment, FolderAttachment } from "../../shared/attachments";
import type { HistoryEntry } from "../../shared/workspace";
import type { GeneratedImageIdentity } from "../../shared/generated-image";
import type { DoctorObjectSource } from "../../shared/doctor";
import { prepareSdkLiveTurn, resolveSdkLiveHistory } from "./sdk-live-turn";
import { visibleDeliveredUsers, type DeliveredUser } from "./delivered-users";
import { subagentLivePresentation } from "./subagent-live-presentation";
import { placeRemainingToolSources } from "./unclaimed-tool-placement";

export type PendingUser = {
  text: string;
  attachments: FileAttachment[];
  requestId?: string;
  /** Work-only local folder references sent with the same message. */
  folders?: FolderAttachment[];
};



/** OMP configuration records are history metadata, not conversation content. */
export function isRenderableConversationEntry(entry: HistoryEntry): boolean {
  return [
    "user",
    "assistant",
    "toolResult",
    "compaction",
    "branch_summary",
    "custom_message",
    "sdkSubagent",
    "bashExecution",
  ].includes(entry.kind);
}

function isEmptyAssistant(entry: HistoryEntry): boolean {
  return (
    entry.kind === "assistant" &&
    !entry.sdkMedia &&
    !entry.sdkAttachments?.length &&
    !entry.stopped &&
    !entry.text.trim() &&
    !(entry.thinking ?? "").trim()
  );
}

function turnPartKey(
  part: Extract<TurnPart, { type: "text" }>,
  fallbackId: string,
): string {
  // messageKey hashes the changing text for history reconciliation. It is not
  // a display identity. Native creation time survives both tokens and storage.
  const owner = part.timestamp ?? part.messageId ?? fallbackId;
  return `${owner}:content:${part.contentIndex ?? 0}${part.activitySliceId ? `:activity:${part.activitySliceId}` : ""}`;
}

/** OMP stores worker transcript pointers as custom messages. They are runtime
 * diagnostics rather than conversation content; worker status is already
 * available from the orchestration projection and Agent details panel. */
function isWorkerTranscriptDiagnostic(entry: HistoryEntry): boolean {
  return (
    entry.kind === "custom_message" &&
    /^[^\n]+ (?:was (?:aborted|completed|failed|cancelled|canceled|stopped)(?: but is still resumable)?|is now idle|ran isolated and cannot be resumed or messaged)\s+—\s+.*transcript at history:\/\/\S+/im.test(entry.text)
  );
}

function lastUserIndex(messages: HistoryEntry[]): number {
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index]?.kind === "user") return index;
  }
  return -1;
}

function firstUserIndex(messages: HistoryEntry[]): number {
  for (let index = 0; index < messages.length; index++) {
    if (messages[index]?.kind === "user") return index;
  }
  return -1;
}

function assistantCount(messages: HistoryEntry[]): number {
  let count = 0;
  for (const entry of messages) {
    if (entry.kind === "assistant" && !isEmptyAssistant(entry)) count++;
  }
  return count;
}

/** Hide the edited message and everything after it while an optimistic
 *  resend is in flight. `cutoff` is an index into the unfiltered branch. */
export function historyBeforeCutoff(
  messages: HistoryEntry[],
  cutoff?: number | null,
): HistoryEntry[] {
  if (cutoff == null || cutoff < 0) return messages;
  return messages.slice(0, cutoff);
}

/** True once the optimistic prompt's user message is in the branch.
 *  A normal send lands at `fromLength`. Edit-and-resend still has the original
 *  user at that index until navigate finishes, so that entry is ignored. */
export function optimisticUserLanded(
  branch: { id: string; kind: string }[] | undefined,
  submission: {
    fromLength: number;
    afterEntryId?: string;
    historyReady?: boolean;
    replacedEntryId?: string;
    replacedEntryIds?: readonly string[];
  },
): boolean {
  if (submission.historyReady === false) return false;
  // During edit-and-resend, OMP can publish the replacement user before it
  // removes the old reply. Keep the cutoff until the entire old suffix is gone.
  const replacedEntryIds = new Set(
    submission.replacedEntryIds ??
      (submission.replacedEntryId ? [submission.replacedEntryId] : []),
  );
  if ((branch ?? []).some((entry) => replacedEntryIds.has(entry.id)))
    return false;
  return (branch ?? [])
    .slice(submissionBranchStart(branch ?? [], submission))
    .some(
      (entry) =>
        entry.kind === "user" && entry.id !== submission.replacedEntryId,
    );
}

export function pendingUserList(
  pending?: PendingUser | PendingUser[] | string | null,
): PendingUser[] {
  if (!pending) return [];
  if (typeof pending === "string") return [{ text: pending, attachments: [] }];
  return Array.isArray(pending)
    ? pending.filter(
        (item) =>
          item.text.trim() ||
          item.attachments.length > 0 ||
          (item.folders?.length ?? 0) > 0,
      )
    : [pending];
}

/** Show local accepted submissions in their own order until history catches
 * up. Runtime state is the fallback for entries that came from elsewhere.
 * Keeping the local list intact avoids confusing two identical texts. */
export function visibleQueuedTextList(
  runtime: readonly string[],
  optimistic: readonly string[],
): string[] {
  return optimistic.length ? [...optimistic] : [...runtime];
}

export function uncoveredTurnParts(
  messages: HistoryEntry[],
  turnParts: readonly TurnPart[],
): TurnPart[] {
  return turnParts.slice(coveredTurnPartCount(messages, turnParts));
}

/** OMP keeps queued follow-ups inside one native activity. Preserve the
 * assistant-message boundary while the persisted history is catching up. */
export function uncoveredTurnGroups(
  messages: HistoryEntry[],
  turnGroups: readonly (readonly TurnPart[])[],
): TurnPart[][] {
  return uncoveredTurnGroupEntries(messages, turnGroups).map(
    ({ parts }) => parts,
  );
}

function uncoveredTurnGroupEntries(
  messages: HistoryEntry[],
  turnGroups: readonly (readonly TurnPart[])[],
): Array<{ index: number; parts: TurnPart[] }> {
  const all = turnGroups.flat();
  const covered = coveredTurnPartCount(messages, all);
  if (covered >= all.length) return [];
  const groups: Array<{ index: number; parts: TurnPart[] }> = [];
  let offset = 0;
  for (const [index, group] of turnGroups.entries()) {
    const start = Math.max(0, covered - offset);
    if (offset + group.length > covered)
      groups.push({ index, parts: group.slice(start) });
    offset += group.length;
  }
  return groups;
}

export function messagesBeforeLiveTurn(
  messages: HistoryEntry[],
): HistoryEntry[] {
  return messages.slice(0, lastUserIndex(messages) + 1);
}

/** User that started the in-flight turn. Extra users after it are queued
 * follow-ups/steers and must not become the live-turn cut point while the
 * previous turn still has tools or other leftover parts. */
export function liveTurnOriginIndex(
  messages: HistoryEntry[],
  turnParts: readonly TurnPart[],
): number {
  const sdkParent = messages.findIndex(entry => entry.kind === "user" && entry.sdkActiveReplyParent);
  if (sdkParent >= 0) return sdkParent;
  const first = firstUserIndex(messages);
  let origin = lastUserIndex(messages);
  if (origin < 0) return origin;
  while (origin > first) {
    const before = messages.slice(0, origin);
    const assistantsBefore = assistantCount(before);
    if (assistantsBefore === 0) {
      if (turnParts.length === 0) break;
      origin = lastUserIndex(before);
      continue;
    }
    const covered = coveredTurnPartCount(before, turnParts);
    const nextPart = turnParts[covered];
    const lastMatched = covered > 0 ? turnParts[covered - 1] : undefined;
    // Previous turn is done when history before this user already holds
    // every live part, or leftover text follows a completed assistant
    // text (the next turn). Leftover tools, leftover text after tools,
    // or an unmatched streaming prefix still belong to the current turn.
    if (covered === turnParts.length) break;
    if (nextPart?.type === "text" && lastMatched?.type === "text") break;
    // None of this run's parts appear in the prefix: those assistants
    // belong to an older run (edit-and-resend / a new prompt after the
    // branch was truncated). Walking back would hide the new user and
    // overlay the live stream onto the first reply.
    if (covered === 0) break;
    origin = lastUserIndex(before);
  }
  return origin;
}

export function deferredLiveUsers(
  messages: HistoryEntry[],
  turnParts: readonly TurnPart[],
): HistoryEntry[] {
  const origin = liveTurnOriginIndex(messages, turnParts);
  if (origin < 0) return [];
  return messages.filter(
    (entry, index) => entry.kind === "user" && index > origin,
  );
}

/** Keep prior turns when the next user message is still optimistic. During a
 * live run, hide users that arrived before the current turn finished. */
export function messagesForLiveTurn(
  messages: HistoryEntry[],
  pendingUser?: PendingUser | PendingUser[] | string | null,
  turnParts?: readonly TurnPart[],
): HistoryEntry[] {
  if (pendingUserList(pendingUser).length) return messages;
  if (!turnParts?.length) return messagesBeforeLiveTurn(messages);
  const origin = liveTurnOriginIndex(messages, turnParts);
  if (origin < 0) return messages;
  const next: HistoryEntry[] = [];
  for (let index = 0; index < messages.length; index++) {
    const entry = messages[index]!;
    if (index <= origin) {
      next.push(entry);
      continue;
    }
    if (entry.kind === "user") break;
    next.push(entry);
  }
  return next;
}

/** Only the previous run can acknowledge its carryover. A later interjection
 * or an older identical reply is not evidence that this reply was persisted. */
export function reconcileCarryover(
  messages: HistoryEntry[],
  agent: Pick<AgentState, "carryoverParts" | "carryoverRun" | "generation">,
): void {
  const run = agent.carryoverRun;
  if (
    !run ||
    run.generation >= agent.generation ||
    (!agent.carryoverParts.length && !run.stopped)
  )
    return;
  // Exact native identities survive SDK timestamp rounding and a new run
  // beginning in the same millisecond. A time window must not duplicate them.
  if (!run.stopped && agent.carryoverParts.every(part => part.type === "tools" ||
      (!!part.messageKey && messages.some(entry => entry.messageKey === part.messageKey))) &&
      historyCoversTurn(messages, agent.carryoverParts)) return;
  // SDK receipts identify the run's user even when its timestamp was rounded
  // down before begin(). Time windows remain a fallback for native histories.
  const ownedUser = messages.findIndex(entry => entry.kind === "user" && entry.runtimeGeneration === run.generation);
  const newerUser = messages.findIndex(entry => entry.kind === "user" &&
    entry.runtimeGeneration !== undefined && entry.runtimeGeneration > run.generation);
  const nextUser = ownedUser >= 0
    ? messages.findIndex((entry, index) => index > ownedUser && entry.kind === "user")
    : newerUser >= 0 ? newerUser
      : messages.findIndex(entry => entry.kind === "user" && Date.parse(entry.timestamp) >= run.endedAt);
  const previousUser = ownedUser >= 0 ? ownedUser : messages.map((entry, index) => entry.kind === "user" &&
    (nextUser < 0 || index < nextUser) && (newerUser >= 0 ||
      (Date.parse(entry.timestamp) >= run.startedAt && Date.parse(entry.timestamp) < run.endedAt))).lastIndexOf(true);
  // SDK terminal writes may finish after the next run starts. Their reply
  // parent fixes display order; their save timestamp does not own the turn.
  const previousRun = run.stopped && previousUser >= 0 ? messages.slice(previousUser + 1, nextUser < 0 ? undefined : nextUser) : messages.filter((entry) => {
    const at = Date.parse(entry.timestamp);
    return at >= run.startedAt && at < run.endedAt;
  });
  const covered = historyCoversTurn(previousRun, agent.carryoverParts);
  if (covered && (!run.stopped || previousRun.some(entry => entry.stopped))) return;
  if (covered && run.stopped) {
    const reply = previousRun.filter(entry => entry.kind === "assistant").at(-1);
    if (reply) {
      messages[messages.indexOf(reply)] = { ...reply, stopped: true };
      return;
    }
  }
  const text = agent.carryoverParts
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("")
    .trim();
  if (!text && !run.stopped) return;
  const thinking = agent.carryoverParts.filter(part => part.type === "text").map(part => part.thinking).join("");
  const currentStart = ownedUser >= 0 || newerUser >= 0 ? nextUser : messages.findIndex(
    (entry) => Date.parse(entry.timestamp) >= run.endedAt,
  );
  messages.splice(currentStart < 0 ? messages.length : currentStart, 0, {
    stopped: run.stopped,
    thinking,
    id: `carryover-${run.generation}`,
    parentId: null,
    kind: "assistant",
    label: text,
    text,
    timestamp: "",
    depth: 0,
  });
}

export function historyCoversTurn(
  messages: HistoryEntry[],
  turnParts: readonly TurnPart[],
): boolean {
  if (turnParts.length === 0) return true;
  return coveredTurnPartCount(messages, turnParts) === turnParts.length;
}

/** Keep the in-flight turn on screen until history matches, even after settle. */
export function isLiveTurnVisible(input: {
  matchesSession: boolean;
  preview: boolean;
  messages: HistoryEntry[];
  turnParts: readonly TurnPart[];
  /** Keep the current Main-owned turn readable through settlement. */
  retainRuntime?: boolean;
}): boolean {
  return (
    input.matchesSession &&
    !input.preview &&
    ((input.retainRuntime && input.turnParts.length > 0) ||
      !historyCoversTurn(input.messages, input.turnParts))
  );
}

function lastAssistantAfterLatestUser(
  messages: HistoryEntry[],
): HistoryEntry | undefined {
  const latestUserIndex = lastUserIndex(messages);
  for (let index = messages.length - 1; index > latestUserIndex; index--) {
    const entry = messages[index];
    if (entry?.kind === "assistant") return entry;
  }
}

function assistantCoversStream(
  entry: HistoryEntry,
  stream: { text: string; thinking: string },
): boolean {
  return (
    entry.text === stream.text && (entry.thinking ?? "") === stream.thinking
  );
}

function overlayTool(
  history?: ToolCard,
  live?: ToolCard,
): ToolCard | undefined {
  if (!live) return history;
  if (!history) return live;
  return {
    id: live.id,
    name: live.name || history.name,
    args: live.args || history.args,
    output: live.output || history.output,
    status: live.status,
    startedAt: live.startedAt || history.startedAt,
    elapsedMs: Math.max(live.elapsedMs, history.elapsedMs),
    ...((live.patch ?? history.patch)
      ? { patch: live.patch ?? history.patch }
      : {}),
  };
}

/** History may contain the native Task wrapper with its projected children,
 * while the live turn exposes those children as individual tools. Keep only
 * children that are not already represented by the live frame. */
function withoutLiveSubagentChildren(
  history: ToolCard | undefined,
  liveIds: ReadonlySet<string>,
): ToolCard | undefined {
  const children = history?.subagentTools;
  if (!history || !children?.length) return history;
  const remaining = children.filter((child) => !liveIds.has(child.id));
  if (remaining.length === children.length) return history;
  if (!remaining.length) return undefined;
  return { ...history, subagentTools: remaining };
}

export function resolveStream(input: {
  messages: HistoryEntry[];
  turnParts?: readonly TurnPart[];
  live?: { text: string; thinking: string } | null;
  held?: { text: string; thinking: string } | null;
}): {
  stream: { text: string; thinking: string } | null;
  hold: { text: string; thinking: string } | null;
} {
  // Structured parts already describe the whole run, including messages that
  // history has taken over. The cumulative text is not another reply.
  if (input.turnParts?.length) return { stream: null, hold: null };
  const live = input.live;
  const last = lastAssistantAfterLatestUser(input.messages);
  if (live && (live.text.trim() || live.thinking.trim())) {
    if (last && (assistantCoversStream(last, live) || last.text === live.text))
      return { stream: null, hold: null };
    return { stream: live, hold: { text: live.text, thinking: live.thinking } };
  }
  const held = input.held;
  if (!held || !(held.text.trim() || held.thinking.trim()))
    return { stream: null, hold: null };
  if (last && (assistantCoversStream(last, held) || last.text === held.text))
    return { stream: null, hold: null };
  return { stream: held, hold: held };
}

const LIVE_REPLY_STATUSES: ReadonlySet<AgentState["status"]> = new Set([
  "starting",
  "running",
  "waiting_input",
  "retrying",
  "compacting",
  "stopping",
]);

/** Placeholder until the first persisted assistant: false has no row,
 * waiting is active, and stopped preserves an inactive terminal row. */
export type ReplyPlaceholder = false | "waiting" | "stopped";

export function expectingAssistantReply(input: {
  messages: HistoryEntry[];
  pendingUser?: PendingUser | PendingUser[] | string | null;
  busy: boolean;
  status: AgentState["status"];
}): ReplyPlaceholder {
  if (pendingUserList(input.pendingUser).length)
    return ["settled", "failed", "stopped"].includes(input.status) ? false : "waiting";
  // A stopped turn still needs a transcript row so the user can distinguish
  // an interrupted reply from a missing message. Only add it when the latest
  // visible conversation item is a user message.
  if (input.status === "stopped") {
    for (let index = input.messages.length - 1; index >= 0; index--) {
      const entry = input.messages[index];
      if (entry?.kind === "user") return "stopped";
      if (entry?.kind === "assistant" && !isEmptyAssistant(entry)) return false;
    }
    return false;
  }
  if (!input.busy || !LIVE_REPLY_STATUSES.has(input.status)) return false;
  for (let index = input.messages.length - 1; index >= 0; index--) {
    const entry = input.messages[index];
    if (entry?.kind === "user") return "waiting";
    if (entry?.kind === "assistant" && !isEmptyAssistant(entry)) return false;
  }
  return false;
}

function sourceHasReply(source: ChatSource): boolean {
  if (source.type === "tool") return true;
  if (source.type === "stream")
    return !!(source.text.trim() || source.thinking.trim());
  if (source.type !== "entry") return false;
  if (source.entry.tool) return true;
  return source.entry.kind === "assistant" && !isEmptyAssistant(source.entry);
}

function replyStartedAfterLastUser(sources: ChatSource[]): boolean {
  let lastUser = -1;
  for (let index = 0; index < sources.length; index++) {
    const source = sources[index];
    if (source?.type === "entry" && source.entry.kind === "user")
      lastUser = index;
  }
  for (let index = lastUser + 1; index < sources.length; index++) {
    const source = sources[index];
    if (source && sourceHasReply(source)) return true;
  }
  return false;
}

export function assembleChatSources(snapshot: {
  messages: HistoryEntry[];
  pendingUser?: PendingUser | PendingUser[] | string | null;
  // Keep the pending turn boundary while rendering only unconfirmed bubbles.
  pendingToDisplay?: PendingUser[];
  /** An optimistic send can arrive while the finished runtime is still visible. */
  pendingAfterRuntime?: boolean;
  stream?: { text: string; thinking: string } | null;
  streamActive?: boolean;
  liveTools?: readonly ToolCard[];
  deliveredUsers?: readonly DeliveredUser[];
  turnParts?: readonly TurnPart[];
  turnGroups?: readonly (readonly TurnPart[])[];
  thinkingActive?: boolean;
  inFlightToolCallIds?: readonly string[];
  awaitingReply?: ReplyPlaceholder;
  runtimeGeneration?: number;
  /** Current Work only; explicit history never retains runtime output. */
  retainRuntime?: boolean;
}): ChatSource[] {
  const { history, awaitingParent } = resolveSdkLiveHistory(snapshot.messages, snapshot.runtimeGeneration);
  const input = history === snapshot.messages ? snapshot : { ...snapshot, messages: history };
  const sources: ChatSource[] = [];
  const subagents = subagentLivePresentation(input.messages, input.liveTools ?? []);
  const liveById = new Map(
    (input.liveTools ?? []).map((tool) => [tool.id, tool]),
  );
  const liveToolIds = new Set(liveById.keys());
  const pendingUsers = pendingUserList(input.pendingUser);
  const sdkOverlay = input.retainRuntime || !historyCoversTurn(input.messages, input.turnParts ?? [])
    ? prepareSdkLiveTurn(input.messages, input.runtimeGeneration, input.turnParts ?? []) : null;
  // Local history stays visible during settlement. Render only the runtime parts it has yet to cover.
  const coverageMessages = sdkOverlay || awaitingParent ? [] : input.messages;
  const indexedLiveGroups = input.turnGroups?.length
    ? uncoveredTurnGroupEntries(coverageMessages, input.turnGroups)
    : null;
  const liveGroups = indexedLiveGroups?.map(({ parts }) => parts) ?? null;
  const liveParts = liveGroups
    ? liveGroups.flat()
    : uncoveredTurnParts(coverageMessages, input.turnParts ?? []);
  const liveTurn = liveParts.length > 0;
  // AgentState.text is the cumulative text of every assistant message in the
  // current run, while turnParts preserves the individual text segments
  // around tool calls. Once a visible text segment exists, rendering the
  // cumulative stream as well repeats the earlier segment(s).
  const hasLiveText = liveParts.some(
    (part) =>
      part.type === "text" &&
      (part.text.trim().length > 0 || part.thinking.trim().length > 0),
  );
  let messages = liveTurn ? sdkOverlay?.messages ?? input.messages : input.messages;
  if (liveTurn && !awaitingParent)
    messages = messagesForLiveTurn(messages, pendingUsers, input.turnParts);
  messages = subagents.visible(messages);
  const deliveredUsers = visibleDeliveredUsers(
    messages,
    input.deliveredUsers ?? [],
    !!sdkOverlay,
  );
  if (sdkOverlay) {
    if (sdkOverlay.pendingParent && !deliveredUsers.some(user => user.entry.id === sdkOverlay.pendingParent?.id))
      deliveredUsers.push({ afterGroup: input.turnGroups?.length ?? 1, entry: sdkOverlay.pendingParent });
    const boundaryIds = new Set(deliveredUsers.map(user => user.entry.id));
    messages = messages.filter(entry => !boundaryIds.has(entry.id));
  }
  const historyByToolId = new Map<string, HistoryEntry>();
  const nativeToolIds = new Map<string, string>();
  const runtimeParent = awaitingParent ? undefined : input.messages.find(entry => entry.kind === "user" && entry.sdkActiveReplyParent)?.id ??
    input.messages[lastUserIndex(input.messages)]?.id;
  for (const entry of input.messages) {
    if (entry.tool) {
      historyByToolId.set(entry.tool.id, entry);
      const nativeId = entry.sdkRunId && (input.runtimeGeneration === undefined ? liveToolIds.has(entry.toolCallIds?.[0] ?? "") : entry.runtimeGeneration === input.runtimeGeneration) ? entry.toolCallIds?.[0] : undefined;
      if (nativeId) {
        nativeToolIds.set(entry.tool.id, nativeId);
        historyByToolId.set(nativeId, entry);
      }
      if (!nativeId && runtimeParent && entry.sdkToolCallId && entry.sdkReplyTo === runtimeParent && liveToolIds.has(entry.sdkToolCallId)) {
        nativeToolIds.set(entry.tool.id, entry.sdkToolCallId);
        historyByToolId.set(entry.sdkToolCallId, entry);
      }
    }
  }
  const claimed = new Set<string>();
  const pushTool = (sourceId: string, target: ChatSource[] = sources) => {
    const id = nativeToolIds.get(sourceId) ?? sourceId;
    if (claimed.has(id)) return;
    const finishedEntry = subagents.finished.get(id);
    if (finishedEntry) {
      claimed.add(id); claimed.add(sourceId);
      target.push({type: "entry", entry: finishedEntry});
      return;
    }
    const history = withoutLiveSubagentChildren(
      historyByToolId.get(id)?.tool,
      liveToolIds,
    );
    const projectedTool = overlayTool(history, liveById.get(id));
    const tool = projectedTool;
    if (!tool) return;
    claimed.add(id);
    claimed.add(sourceId);
    const historyEntry = historyByToolId.get(id);
    const generatedImages = historyEntry?.generatedImages?.map((image) => ({
      entryId: historyEntry.id,
      ...image,
    }));
    // A parent Task can contain multiple children. Keep their original order
    // while replacing each completed child with its SDK-owned entry.
    if (tool.subagentTools?.some(child => subagents.finished.has(child.id))) {
      let pending: ToolCard[] = [];
      const flush = () => {
        if (pending.length) target.push({type: "tool", tool: {...tool, id: `${tool.id}:children:${pending[0]!.id}`, subagentTools: pending}});
        pending = [];
      };
      for (const child of tool.subagentTools) {
        claimed.add(child.id);
        const entry = subagents.finished.get(child.id);
        if (!entry) { pending.push(child); continue; }
        flush();
        target.push({type: "entry", entry});
      }
      flush();
    } else target.push({
      type: "tool",
      tool,
      ...(generatedImages?.length ? { generatedImages } : {}),
    });
  };
  const pushContentPart = (
    part: Extract<TurnPart, { type: "text" }>,
    entry: HistoryEntry,
    active = false,
    thinkingActive = false,
    diagnosticSource?: DoctorObjectSource,
  ) => {
    const key = turnPartKey(part, entry.id);
    const timestamp = part.timestamp ?? entry.timestamp;
    if (part.thinking.length > 0)
      sources.push({
        type: "thinking",
        sdkReadPositions: entry.sdkReadPositions,
        key: `${key}:thinking`,
        ...(part.messageId ? { messageId: part.messageId } : {}),
        text: part.thinking,
        responseId: part.messageId,
        timestamp,
        active: active && thinkingActive,
      });
    if (part.text.length > 0)
      sources.push({
        type: "entry",
        ...(part.messageId ? { messageId: part.messageId } : {}),
        active,
        responseId: part.messageId,
        entry: {
          ...entry,
          id: `${key}:text`,
          label: part.text,
          text: part.text,
          thinking: undefined,
          turnParts: undefined,
          toolCallIds: undefined,
          timestamp,
          ...(part.messageId ? sdkOverlay?.artifacts.get(part.messageId) : {}),
        },
        ...(diagnosticSource ? { diagnosticSource } : {}),
      });
  };
  for (const entry of messages) {
    if (entry.sdkSubagent?.activity) claimed.add(`activity:${entry.sdkSubagent.activity.recordId}`);
    if (entry.tool) {
      // Live image metadata supplements the runtime tool at its original position.
      if (entry.generatedImages?.length && !entry.sdkTurnId && liveParts.some(part => part.type === "tools" && part.ids.includes(entry.tool!.id))) continue;
      pushTool(entry.tool.id);
      continue;
    }
    if (entry.kind === "assistant") {
      const diagnosticSource: DoctorObjectSource = {
        kind: "entries",
        source: "history",
        references: [entry.id],
        ...(entry.diagnosticEntryRef
          ? { diagnosticRefs: [entry.diagnosticEntryRef] }
          : {}),
      };
      if (entry.turnParts?.length) {
        for (const part of entry.turnParts) {
          if (part.type === "text")
            pushContentPart(part, entry, false, false, diagnosticSource);
          else {
            for (const id of part.ids) pushTool(id);
            sources.push({ type: "break" });
          }
        }
        // A thinking-only/empty stopped turn has no text part to carry its
        // terminal marker. Preserve that marker inside the same user turn.
        if (entry.stopped && !entry.turnParts.some(part => part.type === "text" && part.text.length))
          sources.push({ type: "entry", diagnosticSource, entry: {
            ...entry, text: "", thinking: undefined, turnParts: undefined, toolCallIds: undefined,
          } });
        continue;
      }
      if (!isEmptyAssistant(entry))
        sources.push({ type: "entry", entry, diagnosticSource });
      for (const id of entry.toolCallIds ?? []) pushTool(id);
      continue;
    }
    sources.push({ type: "entry", entry, diagnosticSource: {
      kind: "entries", source: "history", references: [entry.id],
      ...(entry.diagnosticEntryRef ? { diagnosticRefs: [entry.diagnosticEntryRef] } : {}),
    } });
  }
  const pushPendingUsers = () => (input.pendingToDisplay ?? pendingUsers).forEach((pendingUser, index) => {
    sources.push({
      type: "entry",
      entry: {
        id:
          pendingUsers.length === 1 ? "pending-user" : `pending-user-${index}`,
        parentId: null,
        kind: "user",
        label: pendingUser.text,
        text: pendingUser.text,
        ...(pendingUser.attachments.length
          ? { attachments: pendingUser.attachments }
          : {}),
        ...(pendingUser.folders?.length ? { folders: pendingUser.folders } : {}),
        timestamp: "",
        depth: 0,
      },
    });
  });
  if (!input.pendingAfterRuntime) pushPendingUsers();
  if (awaitingParent) sources.push({ type: "turn-break" });
  let textIndex = 0;
  const groups =
    indexedLiveGroups ??
    (liveParts.length ? [{ index: 0, parts: liveParts }] : []);
  let deliveredIndex = 0;
  const pushDeliveredUsersThrough = (groupIndex: number) => {
    while (deliveredIndex < deliveredUsers.length) {
      const delivered = deliveredUsers[deliveredIndex];
      if (!delivered || delivered.afterGroup > groupIndex) break;
      sources.push({ type: "entry", entry: delivered.entry });
      deliveredIndex++;
    }
  };
  for (const [groupIndex, indexedGroup] of groups.entries()) {
    while (
      deliveredIndex < deliveredUsers.length &&
      (deliveredUsers[deliveredIndex]?.afterGroup ?? 0) <= indexedGroup.index
    )
      pushDeliveredUsersThrough(indexedGroup.index);
    const group = input.retainRuntime ? indexedGroup.parts : indexedGroup.parts.map(part => sdkOverlay?.part(part) ?? part);
    if (groupIndex > 0) sources.push({ type: "turn-break" });
    for (const [partIndex, part] of group.entries()) {
      if (part.type === "text") {
        pushContentPart(
          part,
          {
            id: part.messageId ?? `turn-text-${textIndex++}`,
            parentId: null,
            kind: "assistant",
            label: part.text || part.thinking,
            text: part.text,
            ...(part.thinking ? { thinking: part.thinking } : {}),
            timestamp: part.timestamp ?? "",
            depth: 0,
          },
          input.streamActive !== false &&
            groupIndex === groups.length - 1 &&
            partIndex === group.length - 1,
          input.thinkingActive === true,
          part.messageId
            ? {
                kind: "messages",
                source: "live",
                references: [part.messageId],
                ...(part.diagnosticMessageRef
                  ? { diagnosticRefs: [part.diagnosticMessageRef] }
                  : {}),
              }
            : undefined,
        );
        continue;
      }
      for (const id of part.ids) pushTool(id);
      sources.push({ type: "break" });
    }
  }
  pushDeliveredUsersThrough(Number.MAX_SAFE_INTEGER);
  const inFlight = input.inFlightToolCallIds ?? [];
  const last = lastAssistantAfterLatestUser(
    sources
      .filter((source) => source.type === "entry")
      .map((source) => source.entry),
  );
  if (
    input.stream &&
    (input.stream.text || input.stream.thinking) &&
    !hasLiveText &&
    !(last && !awaitingParent && assistantCoversStream(last, input.stream))
  )
    sources.push({
      type: "stream",
      ...input.stream,
      active: input.streamActive ?? true,
    });
  const visibleUnclaimed = (id: string, live?: ToolCard) =>
    !claimed.has(id) &&
    !!overlayTool(
      withoutLiveSubagentChildren(historyByToolId.get(id)?.tool, liveToolIds),
      live ?? liveById.get(id),
    );
  const pushRemainingTools = () => {
    const remaining: ChatSource[] = [];
    for (const id of inFlight) pushTool(id, remaining);
    for (const tool of input.liveTools ?? []) pushTool(tool.id, remaining);
    placeRemainingToolSources(sources, remaining);
  };
  if (input.pendingAfterRuntime) {
    pushRemainingTools();
    pushPendingUsers();
  }
  if (
    input.awaitingReply &&
    !replyStartedAfterLastUser(sources) &&
    !inFlight.some((id) => visibleUnclaimed(id)) &&
    !(input.liveTools ?? []).some((tool) => visibleUnclaimed(tool.id, tool))
  )
    sources.push({
      type: "stream",
      text: "",
      thinking: "",
      active: input.awaitingReply === "waiting",
    });
  if (!input.pendingAfterRuntime) pushRemainingTools();
  return sources;
}

export function buildChatBlocks(sources: ChatSource[]): ChatBlock[] {
  const blocks: ChatBlock[] = [];
  let mergeTools = true;
  for (const source of sources) {
    if (source.type === "turn-break") {
      blocks.push({ type: "turn-break" });
      mergeTools = true;
      continue;
    }
    if (source.type === "break") {
      mergeTools = false;
      continue;
    }
    if (source.type === "tool") {
      const last = blocks[blocks.length - 1];
      if (mergeTools && last?.type === "tools") {
        last.tools.push(source.tool);
        if (source.generatedImages?.length)
          last.generatedImages = [
            ...(last.generatedImages ?? []),
            ...source.generatedImages,
          ];
      } else
        blocks.push({
          type: "tools",
          tools: [source.tool],
          ...(source.generatedImages?.length
            ? { generatedImages: source.generatedImages }
            : {}),
        });
      mergeTools = true;
      continue;
    }
    if (source.type === "stream") {
      if (source.thinking.trim())
        blocks.push({
          type: "thinking",
          key: "stream:thinking",
          text: source.thinking,
          active: source.active !== false,
        });
      if (source.text.trim() || !source.thinking.trim())
        blocks.push({
          type: "message",
          key: "stream:text",
          kind: "assistant",
          text: source.text,
          streaming: source.active !== false,
        });
      continue;
    }
    if (source.type === "thinking") {
      blocks.push(source);
      continue;
    }
    if (
      isEmptyAssistant(source.entry) ||
      isWorkerTranscriptDiagnostic(source.entry)
    )
      continue;
    blocks.push({
      type: "message",
      key: source.entry.id,
      ...((source.messageId ?? source.entry.sdkResponseId)
        ? { messageId: source.messageId ?? source.entry.sdkResponseId } : {}),
      kind: source.entry.kind,
      text: source.entry.text,
      responseId: source.responseId ?? source.entry.sdkResponseId,
      referenceRanges: source.entry.referenceRanges,
      thinking: source.entry.thinking,
      thinkingMs: source.entry.thinkingMs,
      stopped: source.entry.stopped,
      attachments: source.entry.attachments,
      folders: source.entry.folders,
      unavailableFolders: source.entry.unavailableFolders,
      sdkMedia: source.entry.sdkMedia,
      ...(source.entry.sdkSubagent ? {sdkSubagent: source.entry.sdkSubagent} : {}),
      sdkAttachments: source.entry.sdkAttachments,
      sdkTurnId: source.entry.sdkTurnId,
      sdkReadPositions: source.entry.sdkReadPositions,
      resourceDelivery: source.entry.resourceDelivery,
      timestamp: source.entry.timestamp,
      streaming: source.active,
      ...(source.diagnosticSource ? { diagnosticSource: source.diagnosticSource } : {}),
    });
  }
  return blocks;
}

export type AssistantTurnSegment = {
  kind: "process";
  key: string;
  parts: AssistantPart[];
};

/** Preserve each independent response body; tool-leading narration stays folded. */
export function projectAssistantTurn(
  parts: readonly AssistantPart[],
  keepLastTextVisible = false,
) {
  let lastTextIndex = parts.length - 1;
  if (keepLastTextVisible) {
    while (lastTextIndex >= 0) {
      const part = parts[lastTextIndex];
      if (part?.type === "text" && part.text.trim()) break;
      lastTextIndex--;
    }
  }
  const last = parts[lastTextIndex];
  const isTrailingReply = last?.type === "text" && last.text.trim().length > 0;
  let replyStart = lastTextIndex;
  if (isTrailingReply) {
    while (replyStart > 0 && parts[replyStart - 1]?.type === "text") replyStart--;
  }
  const visible = new Set<AssistantPart>();
  if (isTrailingReply)
    for (let index = replyStart; index <= lastTextIndex; index++) visible.add(parts[index]!);
  for (let index = 1; index < parts.length; index++) {
    const next = parts[index]!;
    const previous = parts[index - 1]!;
    if ((next.type !== "text" && next.type !== "thinking") || !next.responseId ||
        previous.type !== "text" || !previous.responseId || previous.responseId === next.responseId) continue;
    // Only cross an observed native response boundary, never a tool or unknown ID.
    for (let before = index - 1; before >= 0; before--) {
      const part = parts[before]!;
      if (part.type !== "text" || part.responseId !== previous.responseId) break;
      visible.add(part);
    }
  }
  const responses = parts.filter((part): part is Extract<AssistantPart, { type: "text" }> =>
    part.type === "text" && visible.has(part));
  const trailingReply = parts[replyStart];
  return {
    process: parts.filter(part => !visible.has(part)),
    responses,
    trailingReply: isTrailingReply && trailingReply?.type === "text" ? trailingReply : undefined,
  };
}

/** Finished commands stay inside the process, so the collapsed summary hides them. */
export function segmentAssistantProcess(
  parts: readonly AssistantPart[],
): AssistantTurnSegment[] {
  if (!parts.length) return [];
  const first = parts[0]!;
  const key =
    first.key ?? (first.type === "tools" ? first.tools[0]?.id : undefined);
  if (!key) return [];
  return [{ kind: "process", key, parts: [...parts] }];
}

export { groupProcessBodyItems, type ProcessActivityPart } from "./process-body-items";

/** Keep worker status narration readable when the runtime repeats an identical
 * adjacent update across streamed message parts. Ordinary assistant replies
 * are left untouched; the structured worker card is the canonical status UI. */
export function visibleAssistantTextParts(
  parts: AssistantPart[],
  hasWorkers: boolean,
): Extract<AssistantPart, { type: "text" }>[] {
  const visible: Extract<AssistantPart, { type: "text" }>[] = [];
  let previousText = "";

  for (const part of parts) {
    if (part.type !== "text" || !part.text.trim()) continue;
    if (!hasWorkers) {
      visible.push(part);
      continue;
    }

    const paragraphs = part.text.split(/\n{2,}/);
    const uniqueParagraphs = paragraphs.filter(
      (paragraph, index) =>
        index === 0 || paragraph.trim() !== paragraphs[index - 1].trim(),
    );
    const text = uniqueParagraphs.join("\n\n");
    const normalized = text.trim();
    if (!normalized || normalized === previousText) continue;
    visible.push(text === part.text ? part : { ...part, text });
    previousText = normalized;
  }

  return visible;
}

function sameGeneratedImages(
  a: GeneratedImageIdentity[] | undefined,
  b: GeneratedImageIdentity[] | undefined,
): boolean {
  return sameBy(
    a ?? [],
    b ?? [],
    (left, right) =>
      left.entryId === right.entryId &&
      left.index === right.index &&
      left.mimeType === right.mimeType &&
      left.bytes === right.bytes,
  );
}

function sameFolders(
  a: FolderAttachment[] | undefined,
  b: FolderAttachment[] | undefined,
): boolean {
  return sameBy(
    a ?? [],
    b ?? [],
    (m, n) => m.id === n.id && m.name === n.name,
  );
}

function sameAttachments(
  a: FileAttachment[] | undefined,
  b: FileAttachment[] | undefined,
): boolean {
  return sameBy(
    a ?? [],
    b ?? [],
    (m, n) => m.id === n.id && m.name === n.name && m.size === n.size,
  );
}

function sameTools(a: ToolCard[], b: ToolCard[]): boolean {
  return sameBy(a, b, sameToolCard);
}

function isUserItem(item: ChatItem): boolean {
  return item.type === "message" && item.kind === "user";
}

/** Assistant turns that belong to the in-flight run: after the user message
 *  that started them, ignoring trailing follow-up users that have no reply
 *  yet. Earlier turns stay settled even if the agent is busy. */
export function liveRunAssistantIndexes(items: ChatItem[]): number[] {
  let lastUser = -1;
  let lastAssistant = -1;
  for (let index = 0; index < items.length; index++) {
    const item = items[index];
    if (!item) continue;
    if (isUserItem(item)) lastUser = index;
    if (item.type === "assistant") lastAssistant = index;
  }
  if (lastAssistant < 0) return [];
  let origin = lastUser;
  if (lastAssistant < lastUser) {
    origin = -1;
    for (let index = 0; index < lastAssistant; index++) {
      if (isUserItem(items[index]!)) origin = index;
    }
  }
  let latest = -1;
  for (let index = origin + 1; index <= lastAssistant; index++) {
    if (items[index]?.type === "assistant") latest = index;
  }
  return latest >= 0 ? [latest] : [];
}

function sameDiagnosticSource(left: DoctorObjectSource | undefined, right: DoctorObjectSource | undefined): boolean {
  return left === right || (!!left && !!right && left.kind === right.kind && left.source === right.source &&
    sameBy(left.references, right.references, (a, b) => a === b) &&
    sameBy(left.diagnosticRefs ?? [], right.diagnosticRefs ?? [], (a, b) => a === b));
}

function sameAssistantPart(a: AssistantPart, b: AssistantPart): boolean {
  if (a.type !== b.type) return false;
  if (a.type === "text" && b.type === "text")
    return a.key === b.key && a.messageId === b.messageId && a.text === b.text &&
      a.timestamp === b.timestamp && a.responseId === b.responseId &&
      sameDiagnosticSource(a.diagnosticSource, b.diagnosticSource);
  if (a.type === "thinking" && b.type === "thinking")
    return (
      a.key === b.key &&
      a.messageId === b.messageId &&
      a.text === b.text &&
      a.timestamp === b.timestamp && a.responseId === b.responseId &&
      a.active === b.active
    );
  if (a.type === "agents" && b.type === "agents")
    return (
      a.key === b.key &&
      sameBy(
        a.entries,
        b.entries,
        (left, right) =>
          left.recordId === right.recordId &&
          left.position === right.position &&
          left.title === right.title,
      )
    );
  return (
    a.type === "tools" && b.type === "tools" && sameTools(a.tools, b.tools)
  );
}

function sameChatItem(
  cached: ChatItem,
  item: ChatItem,
  streaming: boolean,
): boolean {
  if (cached.type !== item.type) return false;
  if (item.type === "assistant" && cached.type === "assistant")
    return (
      cached.readingKey === item.readingKey &&
      cached.stopped === item.stopped &&
      cached.streaming === streaming &&
      (cached.timestamp ?? "") === (item.timestamp ?? "") &&
      (cached.thinkingMs ?? 0) === (item.thinkingMs ?? 0) &&
      (cached.elapsedMs ?? 0) === (item.elapsedMs ?? 0) &&
      sameGeneratedImages(cached.generatedImages, item.generatedImages) &&
      sameBy(cached.sdkAttachments ?? [], item.sdkAttachments ?? [], (a, b) =>
        a.messageId === b.messageId && a.position === b.position && a.type === b.type && a.name === b.name && a.size === b.size) &&
      sameBy(cached.parts, item.parts, sameAssistantPart)
    );
  if (item.type === "message" && cached.type === "message")
    return (
      cached.kind === item.kind &&
      cached.messageId === item.messageId &&
      cached.text === item.text &&
      sameBy(cached.referenceRanges ?? [], item.referenceRanges ?? [], (a, b) =>
        a.start === b.start && a.end === b.end && a.feedId === b.feedId &&
        a.attachedSeparately === b.attachedSeparately &&
        a.choice?.kind === b.choice?.kind && a.choice?.id === b.choice?.id &&
        a.choice?.source?.feedId === b.choice?.source?.feedId &&
        a.choice?.source?.through === b.choice?.source?.through) &&
      cached.resourceDelivery === item.resourceDelivery &&
      cached.sdkSubagent?.recordId === item.sdkSubagent?.recordId &&
      cached.sdkSubagent?.position === item.sdkSubagent?.position &&
      cached.sdkSubagent?.threadId === item.sdkSubagent?.threadId &&
      cached.sdkSubagent?.title === item.sdkSubagent?.title &&
      cached.sdkSubagent?.role === item.sdkSubagent?.role &&
      cached.sdkSubagent?.liveTaskId === item.sdkSubagent?.liveTaskId &&
      cached.sdkMedia?.messageId === item.sdkMedia?.messageId &&
      cached.sdkMedia?.position === item.sdkMedia?.position &&
      cached.sdkMedia?.type === item.sdkMedia?.type &&
      cached.sdkMedia?.name === item.sdkMedia?.name &&
      (cached.thinking ?? "") === (item.thinking ?? "") &&
      (cached.thinkingMs ?? 0) === (item.thinkingMs ?? 0) &&
      (cached.timestamp ?? "") === (item.timestamp ?? "") &&
      !!cached.streaming === !!item.streaming &&
      sameDiagnosticSource(cached.diagnosticSource, item.diagnosticSource) &&
      sameAttachments(cached.attachments, item.attachments) &&
      sameFolders(cached.folders, item.folders) &&
      (cached.unavailableFolders ?? []).join() === (item.unavailableFolders ?? []).join()
    );
  return false;
}

/** 流式期间每个 token 都会重建整份 items。这里按 key + 内容浅比较，内容
 * 未变的条目复用上一次的对象引用（含嵌套 parts / tools），让 memo 化的
 * AssistantTurn/MessageView/ProcessBlock/ToolView 整体跳过重渲染。
 * liveStreaming 只表示「当前会话这轮 run 还没结束」。属于这轮的助手气泡
 * （最后一条用户消息之后，不含更早的回合）整段保持进行中：不看此刻有没有
 * token、工具是不是刚跑完。编辑重发后的旧回复在新用户消息之前，不会被点亮。
 * 以不可变方式写入，不再原地突变数组末项。 */
export function stabilizeChatItems(
  next: ChatItem[],
  cache: Map<string, ChatItem>,
  liveStreaming: boolean,
): ChatItem[] {
  const liveIndexes = new Set(
    liveStreaming ? liveRunAssistantIndexes(next) : [],
  );
  const result: ChatItem[] = new Array(next.length);
  for (let index = 0; index < next.length; index++) {
    const item = next[index]!;
    const streaming = item.streaming === true;
    const live = streaming || liveIndexes.has(index);
    const cached = cache.get(item.key);
    if (cached !== undefined && sameChatItem(cached, item, live)) {
      result[index] = cached;
      continue;
    }
    const stable: ChatItem =
      live === streaming ? item : { ...item, streaming: live };
    result[index] = stable;
    cache.set(item.key, stable);
  }
  return result;
}

export function assistantTurnHasReplyText(parts: AssistantPart[]): boolean {
  return parts.some((part) => part.type === "text" && !!part.text.trim());
}
