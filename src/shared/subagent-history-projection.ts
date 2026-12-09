import type { SdkSubagentMessage } from "./sdk-subagent-message";

type Comment = Exclude<SdkSubagentMessage, {kind: "entry"}>;
/** One projection bound, shared by the reader, the IPC page and the page merge. */
export const MAX_ROUND_RECORDS = 2048;
export const MAX_ROUND_BYTES = 16 * 1024 * 1024;
const encoder = new TextEncoder();
export function subagentRecordBytes(record: Comment): number {
  return encoder.encode(JSON.stringify(record)).byteLength;
}
type Answer = {responseId: string; partIndex: number; text: string};
type Thinking = {partId: string; partIndex: number; text: string; ended: boolean};
type Tool = {id: string; name?: string; phase: "start" | "end" | "error"; args?: string; output?: string};
type Result = {revision: number; text: string; truncated: boolean};

/** Caller supplies records from one verified root, Thread, sender and round. */
export function projectSubagentRound(input: readonly Comment[]): {
  readonly records: readonly Comment[]; readonly answers: readonly Answer[]; readonly complete: boolean;
  readonly thinking: readonly Thinking[]; readonly tools: readonly Tool[]; readonly result?: Result;
} {
  if (input.length > MAX_ROUND_RECORDS) throw new Error("SDK subagent history exceeds supported size");
  const byRecord = new Map<string, Comment>();
  const bySequence = new Map<number, Comment>();
  let conflict = false;
  let bytes = 0;
  const first = input[0];
  for (const record of input) {
    bytes += subagentRecordBytes(record);
    if (bytes > MAX_ROUND_BYTES) throw new Error("SDK subagent history exceeds supported size");
    if (first && (record.agent_ref !== first.agent_ref || record.round_id !== first.round_id || record.run_ref !== first.run_ref)) {
      conflict = true;
      continue;
    }
    const oldId = byRecord.get(record.record_id), oldSeq = bySequence.get(record.seq);
    if (oldId && JSON.stringify(oldId) !== JSON.stringify(record)) conflict = true;
    if (oldSeq && JSON.stringify(oldSeq) !== JSON.stringify(record)) conflict = true;
    if (!oldId && !oldSeq) { byRecord.set(record.record_id, record); bySequence.set(record.seq, record); }
  }
  const records = [...bySequence.values()].sort((a, b) => a.seq - b.seq);
  const answers = new Map<string, Answer & {next: number}>();
  const thinking = new Map<string, Thinking>();
  const tools = new Map<string, Tool>();
  const chunks = new Map<string, {count: number; parts: Map<number, string>; truncated?: boolean}>();
  const resultRevisions = new Set<number>();
  let previousSeal: Extract<Comment, {kind: "turn_end"}> | undefined;
  for (const record of records) {
    if (record.kind === "answer") {
      const key = `${record.response_id}\0${record.part_index}`;
      const value = answers.get(key) ?? {responseId: record.response_id, partIndex: record.part_index, text: "", next: record.batch_index};
      if (!answers.has(key) && record.batch_index !== 0) conflict = true;
      if (record.batch_index !== value.next) conflict = true;
      else { value.text += record.delta; value.next++; }
      answers.set(key, value);
    }
    if (record.kind === "thinking" || record.kind === "thinking_end") {
      const item = thinking.get(record.part_id) ?? {partId: record.part_id, partIndex: record.part_index, text: "", ended: false};
      if (item.partIndex !== record.part_index || item.ended) conflict = true;
      if (record.kind === "thinking") item.text += record.delta;
      else item.ended = true;
      thinking.set(record.part_id, item);
    }
    if (record.kind === "tool") {
      const item = tools.get(record.tool_call_id);
      if (record.phase === "start") {
        if (item) conflict = true;
        else tools.set(record.tool_call_id, {id: record.tool_call_id, phase: "start", ...(record.name ? {name: record.name} : {})});
      } else if (!item || item.phase !== "start") conflict = true;
      else item.phase = record.phase;
    }
    if (record.kind === "tool_detail" || record.kind === "result_snapshot") {
      const key = record.kind === "tool_detail" ? `tool\0${record.tool_call_id}\0${record.field}` : `result\0${record.result_revision}`;
      const value = chunks.get(key) ?? {count: record.chunk_count, parts: new Map<number, string>(),
        ...(record.kind === "result_snapshot" ? {truncated: record.truncated} : {})};
      if (value.count !== record.chunk_count || value.parts.has(record.chunk_index) ||
        (record.kind === "result_snapshot" && value.truncated !== record.truncated)) conflict = true;
      value.parts.set(record.chunk_index, record.text); chunks.set(key, value);
      if (record.kind === "result_snapshot") resultRevisions.add(record.result_revision);
    }
    if (record.kind === "turn_end") {
      if ((!previousSeal && record.seal_revision !== 1) ||
        (previousSeal && (record.seal_revision !== previousSeal.seal_revision + 1 ||
          record.supersedes_record_id !== previousSeal.record_id || record.outcome !== previousSeal.outcome ||
          (!previousSeal.capture_complete && record.capture_complete)))) conflict = true;
      previousSeal = record;
    }
  }
  for (const key of chunks.keys()) if (key.startsWith("tool\0") && !tools.has(key.split("\0")[1]!)) conflict = true;
  for (const [id, tool] of tools) for (const field of ["args", "output"] as const) {
    const value = chunks.get(`tool\0${id}\0${field}`);
    if (value && value.parts.size === value.count) tool[field] = [...value.parts].sort((a, b) => a[0] - b[0]).map(([, text]) => text).join("");
  }
  const revisions = [...resultRevisions].sort((a, b) => a - b);
  if (revisions.some((value, index) => value !== index + 1)) conflict = true;
  let result: Result | undefined;
  for (const revision of revisions) {
    const value = chunks.get(`result\0${revision}`)!;
    if (value.parts.size === value.count) result = {revision, text: [...value.parts].sort((a, b) => a[0] - b[0]).map(([, text]) => text).join(""), truncated: !!value.truncated};
  }
  const last = records.at(-1);
  if (last?.kind === "turn_end" && last.result_response_id && ![...answers.values()].some(answer => answer.responseId === last.result_response_id)) conflict = true;
  const complete = !conflict && records[0]?.kind === "round_begin" &&
    records.every((record, index) => record.seq === index + 1) &&
    [...chunks.values()].every(value => value.parts.size === value.count) &&
    [...thinking.values()].every(value => value.ended) && [...tools.values()].every(value => value.phase !== "start") &&
    last?.kind === "turn_end" && last.capture_complete;
  return {records, answers: [...answers.values()].map(({responseId, partIndex, text}) => ({responseId, partIndex, text})),
    thinking: [...thinking.values()], tools: [...tools.values()], ...(result ? {result} : {}), complete};
}
