import { MAX_ROUND_BYTES, MAX_ROUND_RECORDS, projectSubagentRound, subagentRecordBytes } from "../../shared/subagent-history-projection";
import type { SubagentSdkRoundBody } from "../../shared/subagent-sdk-history";
import type { AssistantPart } from "../chat/tool-groups";

/** Rebuild across page boundaries before interpreting fragmented records. */
export function subagentSdkPresentation(pages: readonly SubagentSdkRoundBody[]) {
  const records = pages.flatMap(page => page.kind === "page" ? page.records : [])
    .sort((a, b) => b.seq - a.seq);
  const bounded: typeof records = [];
  let bytes = 0;
  for (const record of records) {
    bytes += subagentRecordBytes(record);
    if (bounded.length >= MAX_ROUND_RECORDS || bytes > MAX_ROUND_BYTES) break;
    bounded.push(record);
  }
  const projection = projectSubagentRound(bounded);
  const parts: AssistantPart[] = [];
  const seen = new Set<string>();
  // Older writers could emit an answer immediately before thinking from the
  // same snapshot. Restore their semantic order without moving across tools.
  const ordered = [...projection.records];
  for (let index = 0; index + 1 < ordered.length; index++) {
    const answer = ordered[index], thinking = ordered[index + 1];
    if (answer?.kind === "answer" && thinking?.kind === "thinking" &&
        answer.response_id === thinking.response_id && answer.part_index === thinking.part_index) {
      ordered[index] = thinking;
      ordered[index + 1] = answer;
    }
  }
  for (const record of ordered) {
    const kind = record.kind === "thinking" || record.kind === "thinking_end" ? "thinking"
      : record.kind === "tool" ? "tool" : record.kind === "answer" ? "answer" : null;
    const id = record.kind === "thinking" || record.kind === "thinking_end" ? record.part_id
      : record.kind === "tool" ? record.tool_call_id : record.kind === "answer" ? record.response_id : null;
    if (!kind || !id || seen.has(`${kind}\0${id}`)) continue;
    seen.add(`${kind}\0${id}`);
    if (kind === "thinking") {
      const item = projection.thinking.find(value => value.partId === id);
      if (item?.text) parts.push({type: "thinking", key: `thinking:${id}`, text: item.text});
    } else if (kind === "answer") {
      for (const item of projection.answers.filter(value => value.responseId === id))
        if (!projection.result?.text.trim() || item.text.trim() !== projection.result.text.trim())
          parts.push({type: "text", key: `answer:${id}:${item.partIndex}`, text: item.text});
    } else {
      const item = projection.tools.find(value => value.id === id);
      if (item && (item.args?.trim() || item.output?.trim())) parts.push({type: "tools", key: `tool:${id}`, tools: [{id, name: item.name ?? "tool",
        args: item.args ?? "", output: item.output ?? "", status: item.phase === "end" ? "done" : item.phase === "error" ? "error" : "running",
        startedAt: 0, elapsedMs: 0}]});
    }
  }
  return {parts, complete: projection.complete && bounded.length === records.length, result: projection.result};
}
