import type {SdkMessageView} from "./message-history";
import type {SdkProcessHistoryRow} from "./process-history";
import {parseProcessMessage, type SdkProcessMessage} from "../../shared/sdk-process-message";
import {parseProcessPosition, type SdkProcessPosition} from "../../shared/sdk-process-position";
import {isSdkTextMessageType} from "../../shared/sdk-message-type";
import {parseResponseMessage, type SdkResponseMessage} from "../../shared/sdk-response-message";

type Scope = {parent: string; thread: string};
type Evidence<T> = Scope & {id: string; record: T};
const key = (row: Scope, turn: string) => JSON.stringify([row.parent, row.thread, turn]);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Pure, bounded read projection over the caller's one Feed window. No ext,
 * SDK position, commit seq or tool name can establish a native index. Missing
 * pages and contradictions preserve the original legacy rows as a whole group. */
export function bindProcessPositions(
  rows: readonly SdkProcessHistoryRow[], messages: readonly SdkMessageView[],
): SdkProcessHistoryRow[] {
  const controls: Evidence<SdkProcessPosition>[] = [];
  const sources: Evidence<SdkProcessMessage>[] = [];
  const answers: Evidence<SdkResponseMessage>[] = [];
  for (const message of messages) {
    if (message.sender_id !== "10000" || message.is_me !== 0 || message.decrypt_status !== 1 ||
        message.thread_begin === 1 || !isSdkTextMessageType(message.message_type_id)) continue;
    const parent = message.reply_msg_id ?? message.reply_message?.id;
    if (!parent || parent === "0") continue;
    try {
      const content = typeof message.content === "string" ? JSON.parse(message.content) : message.content;
      if (typeof content?.text !== "string") continue;
      const scope = {id: message.id, parent, thread: String(message.thread_id ?? "0")};
      const position = parseProcessPosition(content.text);
      if (position) controls.push({...scope, record: position});
      const record = parseProcessMessage(content.text);
      if (record) sources.push({...scope, record});
      const answer = parseResponseMessage(content.text);
      if (answer) answers.push({...scope, record: answer});
    } catch { /* Bad source syntax establishes no position evidence. */ }
    if (controls.length > 4096 || sources.length + answers.length > 16384) return [...rows];
  }
  if (!controls.length) return [...rows];
  const groups = new Map<string, SdkProcessHistoryRow[]>();
  for (const row of rows) {
    const identity = key({parent: row.parent, thread: row.thread ?? "0"}, row.record.turn_id);
    groups.set(identity, [...(groups.get(identity) ?? []), row]);
  }
  const indices = new Map<SdkProcessHistoryRow, number>();
  for (const [identity, group] of groups) {
    const candidates = controls.filter(row => key(row, row.record.turn_id) === identity);
    if (!candidates.length) continue;
    const run = group[0]!.record.run_ref;
    let invalid = group.some(row => row.record.run_ref !== run || !sources.some(source =>
      source.id === row.id && key(source, source.record.turn_id) === identity && same(source.record, row.record)));
    const starts = group.filter(row => row.record.kind === "tool" && row.record.phase === "start");
    const byStart = new Map<string, number>();
    const byIndex = new Map<number, string>();
    for (const candidate of candidates) {
      const fact = candidate.record;
      if (fact.run_ref !== run || controls.some(other => (other.record.record_id === fact.record_id || other.id === candidate.id) &&
          (key(other, other.record.turn_id) !== identity || !same(other.record, fact)))) { invalid = true; break; }
      const matching = starts.filter(row => row.record.record_id === fact.tool_record_id &&
        row.record.kind === "tool" && row.record.tool_call_id === fact.tool_call_id);
      const start = matching[0];
      if (!start || matching.some(row => !same(row.record, start.record)) ||
          starts.some(row => row.record.kind === "tool" && row.record.tool_call_id === fact.tool_call_id &&
            row.record.record_id !== fact.tool_record_id) ||
          sources.some(source => source.record.record_id === fact.tool_record_id &&
            (key(source, source.record.turn_id) !== identity || !same(source.record, start.record))) ||
          (byStart.has(fact.tool_record_id) && byStart.get(fact.tool_record_id) !== fact.step_index) ||
          (byIndex.has(fact.step_index) && byIndex.get(fact.step_index) !== fact.tool_record_id) ||
          group.some(row => (row.record.kind === "thinking" || row.record.kind === "thinking_end") &&
            row.record.part_index === fact.step_index) ||
          answers.some(answer => key(answer, answer.record.turn_id) === identity && answer.record.part_index === fact.step_index)) {
        invalid = true; break;
      }
      byStart.set(fact.tool_record_id, fact.step_index);
      byIndex.set(fact.step_index, fact.tool_record_id);
    }
    if (invalid || starts.some(row => !byStart.has(row.record.record_id))) continue;
    for (const row of starts) indices.set(row, byStart.get(row.record.record_id)!);
  }
  return rows.map(row => indices.has(row) ? {...row, stepIndex: indices.get(row)!} : row);
}
