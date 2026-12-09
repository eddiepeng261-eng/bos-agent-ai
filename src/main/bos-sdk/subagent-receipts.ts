import { isProcessThreadEntry } from "./process-thread-history";
import { createHash } from "node:crypto";
import { isSdkTextMessageType } from "../../shared/sdk-message-type";
import { parseSubagentMessage } from "../../shared/sdk-subagent-message";
import type { SdkMessageView } from "./message-history";

function textOf(row: SdkMessageView): string | undefined {
  if (!isSdkTextMessageType(row.message_type_id)) return undefined;
  let content: unknown = row.content;
  if (typeof content === "string") {
    try { content = JSON.parse(content); } catch { return undefined; }
  }
  return content && typeof content === "object" && "text" in content && typeof content.text === "string" ? content.text : undefined;
}

/** SDK transport metadata identifies the sender. The envelope identifies the round. */
export function sdkSubagentRecord(row: SdkMessageView) {
  if (row.is_me === 1 || row.sender_id === "10000" || !/^[1-9]\d{0,63}$/.test(row.sender_id))
    return null;
  const text = textOf(row);
  return text ? parseSubagentMessage(text) : null;
}

export function sdkSubagentEntry(row: SdkMessageView) {
  if (row.thread_begin !== 1 || isProcessThreadEntry(row)) return null;
  const text = textOf(row);
  const parsed = text ? parseSubagentMessage(text) : null;
  const record = parsed?.kind === "entry" ? parsed : null;
  const threadId = typeof row.thread_id === "string" && /^[1-9]\d{0,63}$/.test(row.thread_id)
    ? row.thread_id : undefined;
  const plainText = text && !text.startsWith("BOSAGENT_SUBAGENT_") ? text : "";
  const senderName = typeof row.sender_name === "string" ? row.sender_name.slice(0, 120) : "";
  return {record, threadId, senderId: row.sender_id, title: record?.title ?? plainText.slice(0, 180),
    role: record?.role ?? senderName, agentName: record?.agentName};
}

/** A match proves only a readable SDK row, not server delivery or author authority. */
export function subagentEntryReceipt(rows: readonly SdkMessageView[], identity: {
  agent_ref: string; round_id: string; run_ref: string; record_id: string; senderId: string; entryDigest: string;
}, verified: (row: SdkMessageView) => boolean): {messageId: string; position: number; threadId: string} | null {
  let found: {messageId: string; position: number; threadId: string} | null = null;
  for (const row of rows) {
    if (!verified(row) || row.sender_id !== identity.senderId) continue;
    const text = textOf(row), thread = row.thread_id;
    if (!text || typeof thread !== "string" || !/^[1-9]\d{0,63}$/.test(thread)) continue;
    const record = parseSubagentMessage(text);
    if (!record || record.kind !== "entry" || record.agent_ref !== identity.agent_ref || record.round_id !== identity.round_id ||
      record.run_ref !== identity.run_ref || record.record_id !== identity.record_id ||
      createHash("sha256").update(text).digest("hex") !== identity.entryDigest) continue;
    const current = {messageId: row.id, position: row.position, threadId: thread};
    if (found && (found.messageId !== current.messageId || found.threadId !== current.threadId || found.position !== current.position)) return null;
    found = current;
  }
  return found;
}

/** Caller must verify author, decryption and Feed/Thread ownership independently. */
export function subagentReceiptEvidence(rows: readonly SdkMessageView[], identity: {
  agent_ref: string; round_id: string; run_ref: string;
}, verified: (row: SdkMessageView) => boolean): readonly {recordId: string; seq: number; digest: string}[] {
  const bySeq = new Map<number, {recordId: string; seq: number; digest: string}>();
  const byId = new Map<string, {recordId: string; seq: number; digest: string}>();
  const conflicted = new Set<number>();
  for (const row of rows) {
    if (!verified(row)) continue;
    const text = textOf(row);
    if (!text) continue;
    const record = parseSubagentMessage(text);
    if (!record || record.kind === "entry" || record.agent_ref !== identity.agent_ref ||
      record.round_id !== identity.round_id || record.run_ref !== identity.run_ref) continue;
    const value = {recordId: record.record_id, seq: record.seq, digest: createHash("sha256").update(text).digest("hex")};
    const previous = bySeq.get(value.seq);
    const previousId = byId.get(value.recordId);
    if (previousId && (previousId.seq !== value.seq || previousId.digest !== value.digest)) {
      conflicted.add(value.seq); conflicted.add(previousId.seq);
    }
    if (previous && (previous.recordId !== value.recordId || previous.digest !== value.digest)) conflicted.add(value.seq);
    else bySeq.set(value.seq, value);
    if (!previousId) byId.set(value.recordId, value);
  }
  return [...bySeq.values()].filter(value => !conflicted.has(value.seq)).sort((a, b) => a.seq - b.seq);
}
