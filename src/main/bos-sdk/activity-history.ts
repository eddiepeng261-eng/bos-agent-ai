import type {HistoryEntry} from "../../shared/workspace";
import {parseAgentActivity, type SdkAgentActivity} from "../../shared/sdk-agent-activity";
import {isSdkTextMessageType} from "../../shared/sdk-message-type";
import type {SdkMessageView} from "./message-history";
import {parseProcessMessage} from "../../shared/sdk-process-message";
import {parseProcessBatch} from "../../shared/sdk-process-batch";
import {parseResponseMessage} from "../../shared/sdk-response-message";
import {sdkSubagentEntry} from "./subagent-receipts";
import {resolveActivityAnchor, type ActivityOperation, type ActivityBoundary} from "./activity-anchor";

type Row = {parent: string; thread: string; record: SdkAgentActivity};
/** Caller reads one identity-checked Feed. Arrival position is deliberately absent. */
export function readActivityHistory(messages: readonly SdkMessageView[]): Row[] {
  const rows: Row[] = [];
  for (const message of messages) {
    if (message.sender_id !== "10000" || message.is_me === 1 || message.decrypt_status !== 1 ||
        !isSdkTextMessageType(message.message_type_id)) continue;
    const parent = message.reply_msg_id ?? message.reply_message?.id;
    if (!parent || parent === "0") continue;
    try {
      const content = typeof message.content === "string" ? JSON.parse(message.content) : message.content;
      const record = typeof content?.text === "string" ? parseAgentActivity(content.text) : null;
      if (record) rows.push({parent, thread: String(message.thread_id ?? "0"), record});
    } catch { /* Invalid control data cannot establish an activity. */ }
    if (rows.length > 4096) return [];
  }
  return rows;
}
const compare = (a: ActivityBoundary, b: ActivityBoundary) => a.step - b.step || a.offset - b.offset;
// ext may correlate legacy text, but cannot authenticate its native position.
function hasNativeBody(source: SdkMessageView): boolean {
  try {
    const content = typeof source.content === "string" ? JSON.parse(source.content) : source.content;
    const text = content?.text;
    return typeof text === "string" && Boolean(parseProcessMessage(text) || parseProcessBatch(text) || parseResponseMessage(text));
  } catch { return false; }
}

/** A conservative projection of independently verified process/child evidence.
 * Returns null without modifying inputs whenever the complete association cannot
 * be established. Existing legacy entry/status projection then remains in charge. */
export function projectProcessActivities(
  entry: HistoryEntry, operations: readonly ActivityOperation[], rows: readonly Row[],
  messages: readonly SdkMessageView[], entries: readonly HistoryEntry[], legacyChildren: readonly HistoryEntry[], sourceIds: readonly string[],
): {segments: HistoryEntry[]; children: HistoryEntry[]} | null {
  if (entry.processIncomplete || !entry.turnParts?.length || operations.length !== entry.turnParts.length) return null;
  const candidates = rows.filter(row => row.parent === entry.sdkReplyTo && row.thread === entry.sdkThreadId &&
    row.record.turn_id === entry.sdkTurnId && row.record.run_ref === entry.sdkRunId);
  if (!candidates.length) return null;
  if (!sourceIds.length || sourceIds.some(id => {
    const sources = messages.filter(message => message.id === id);
    const source = sources[0];
    return sources.length !== 1 || !source || source.sender_id !== "10000" || source.is_me === 1 || source.decrypt_status !== 1 ||
      !isSdkTextMessageType(source.message_type_id) || (source.reply_msg_id ?? source.reply_message?.id) !== entry.sdkReplyTo ||
      String(source.thread_id ?? "0") !== entry.sdkThreadId || source.thread_begin === 1 || !hasNativeBody(source);
  })) return null;
  const facts = new Map<string, SdkAgentActivity>(), indices = new Map<number, string>();
  for (const {record} of candidates) {
    const json = JSON.stringify(record);
    // A record identity cannot be reassigned to another parent, thread or turn.
    if (rows.some(row => row.record.record_id === record.record_id &&
        (row.parent !== entry.sdkReplyTo || row.thread !== entry.sdkThreadId || JSON.stringify(row.record) !== json))) return null;
    if (indices.has(record.event_index) && indices.get(record.event_index) !== json) return null;
    indices.set(record.event_index, json);
    facts.set(record.record_id, record);
  }
  const ordered = [...facts.values()].sort((a, b) => a.event_index - b.event_index);
  const groups = new Map<string, SdkAgentActivity[]>();
  for (const fact of ordered) {
    const key = JSON.stringify([fact.agent_ref, fact.round_id, fact.entry_record_id, fact.child_run_ref]);
    groups.set(key, [...(groups.get(key) ?? []), fact]);
  }
  const children: HistoryEntry[] = [], byRecord = new Map<string, HistoryEntry>();
  for (const group of groups.values()) {
    if (group[0]?.kind !== "started" || group.length > 2 || (group.length === 2 && group[1]?.kind !== "finished")) return null;
    const fact = group[0];
    const matches = messages.filter(message => {
      if (message.is_me === 1 || message.sender_id === "10000" || !/^[1-9]\d{0,63}$/.test(message.sender_id) || message.decrypt_status !== 1) return false;
      const child = sdkSubagentEntry(message), record = child?.record;
      return child?.threadId && record?.agent_ref === fact.agent_ref && record.round_id === fact.round_id &&
        record.record_id === fact.entry_record_id && record.run_ref === fact.child_run_ref &&
        (!record.root_message_id || record.root_message_id === entry.sdkReplyTo);
    });
    if (matches.length !== 1) return null;
    const child = entries.find(item => item.id === matches[0]!.id && item.sdkSubagent?.recordId === fact.entry_record_id);
    if (!child || children.includes(child)) return null;
    children.push(child);
    for (const record of group) byRecord.set(record.record_id, child);
  }
  // Do not disturb the old positional presentation of any unassociated child.
  if (legacyChildren.some(child => !children.includes(child))) return null;
  const events: {fact: SdkAgentActivity; boundary: ActivityBoundary}[] = [];
  let previous: ActivityBoundary = {step: 0, offset: 0};
  for (const fact of ordered) {
    const boundary = resolveActivityAnchor(fact.anchor, operations);
    if (!boundary || compare(boundary, previous) < 0) return null;
    events.push({fact, boundary}); previous = boundary;
  }
  const segments: HistoryEntry[] = [];
  let cursor: ActivityBoundary = {step: 0, offset: 0};
  let activitySliceId: string | undefined;
  const append = (end: ActivityBoundary) => {
    const parts: NonNullable<HistoryEntry["turnParts"]> = [];
    while (compare(cursor, end) < 0) {
      const part = entry.turnParts![cursor.step]!;
      if (part.type === "text") {
        const limit = cursor.step === end.step ? end.offset : (part.thinking || part.text).length;
        const value = (part.thinking || part.text).slice(cursor.offset, limit);
        if (value) parts.push({...part, text: part.text ? value : "", thinking: part.thinking ? value : "",
          ...(activitySliceId ? {activitySliceId} : {})});
      } else parts.push(part);
      cursor = cursor.step === end.step ? end : {step: cursor.step + 1, offset: 0};
    }
    if (!parts.length) return;
    const text = parts.flatMap(part => part.type === "text" ? [part.text] : []).join("");
    const thinking = parts.flatMap(part => part.type === "text" ? [part.thinking] : []).join("");
    segments.push({...entry, id: segments.length ? `${entry.id}:activity-segment:${segments.length}` : entry.id,
      text, label: text, thinking, turnParts: parts, stopped: end.step === operations.length && entry.stopped});
  };
  for (const {fact, boundary} of events) {
    append(boundary);
    const child = byRecord.get(fact.record_id)!;
    const activity = fact.kind === "started" ? {kind: fact.kind, recordId: fact.record_id, eventIndex: fact.event_index}
      : {kind: fact.kind, recordId: fact.record_id, eventIndex: fact.event_index, outcome: fact.outcome};
    segments.push({...child, id: `activity:${fact.record_id}`, sdkSubagent: {...child.sdkSubagent!, activity},
      sdkTurnId: entry.sdkTurnId, sdkRunId: entry.sdkRunId, sdkReplyTo: entry.sdkReplyTo, sdkThreadId: entry.sdkThreadId});
    activitySliceId = fact.record_id;
  }
  append({step: operations.length, offset: 0});
  return {segments, children};
}
