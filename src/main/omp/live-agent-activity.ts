import type {AgentState, ToolCard, TurnPart} from "../../shared/agent";
import type {SdkLiveActivitySnapshot} from "../bos-sdk/assistant-sync";
import type {SubagentRecord} from "./subagent-storage";
import {resolveActivityAnchor, type ActivityBoundary} from "../bos-sdk/activity-anchor";
import {TASK_TOOL_NAME} from "../../shared/workers";

const compare = (a: ActivityBoundary, b: ActivityBoundary) => a.step - b.step || a.offset - b.offset;

/** Pure presentation from the existing native transcript and accepted Main facts.
 * No SDK delivery, child detail query, transcript cache or invented narration. */
export function projectLiveAgentActivities(records: readonly SubagentRecord[], state: AgentState,
  snapshot: SdkLiveActivitySnapshot | null): AgentState {
  if (!snapshot?.activities.length || snapshot.generation !== state.generation) return state;
  if (state.runId === null
    ? state.busy || (state.status !== "settled" && state.status !== "stopped" && state.status !== "failed")
    : snapshot.runRef !== state.runId) return state;
  if (snapshot.activities.some(fact => fact.run_ref !== snapshot.runRef || fact.turn_id !== snapshot.turnId)) return state;
  const operations = snapshot.operations;
  const source: TurnPart[] = [];
  const groups: number[] = [];
  for (const part of state.turnParts) {
    const group = Math.max(0, state.turnGroups.findIndex(items => items.some(item => item === part ||
      (item.type === "tools" && part.type === "tools" && item.ids.length === part.ids.length && item.ids.every((id, i) => id === part.ids[i])) ||
      (item.type === "text" && part.type === "text" && item.messageId === part.messageId && item.contentIndex === part.contentIndex &&
        item.text === part.text && item.thinking === part.thinking))));
    if (part.type === "text") {source.push(part); groups.push(group);}
    else {
      const calls = new Map<string, string[]>();
      for (const [i, id] of part.ids.entries()) {
        const call = part.historyIds?.[i] ?? id;
        calls.set(call, [...(calls.get(call) ?? []), id]);
      }
      for (const [call, ids] of calls) {source.push({type: "tools", ids, historyIds: ids.map(() => call)}); groups.push(group);}
    }
  }
  // Native and UI publications can be adjacent frames. Wait for matching facts
  // instead of moving a boundary into an unrelated or incomplete transcript.
  if (source.length !== operations.length || operations.some((operation, i) => {
    const part = source[i]!;
    return operation.kind === "tool" ? part.type !== "tools" || !part.historyIds?.includes(operation.callId!)
      : part.type !== "text" || part.messageId !== operation.messageId || part.contentIndex !== operation.contentIndex ||
        (operation.kind === "thinking" ? part.thinking !== operation.text || !!part.text : part.text !== operation.text || !!part.thinking);
  })) return state;
  const events: {boundary: ActivityBoundary; tool: ToolCard}[] = [];
  const hidden = new Set<string>(), started = new Set<string>();
  let previous: ActivityBoundary = {step: 0, offset: 0};
  for (const fact of [...snapshot.activities].sort((a, b) => a.event_index - b.event_index)) {
    const candidates = records.filter(record => record.snapshot.workflow.rootSessionId === state.sessionId).flatMap(record =>
      record.sdkAssociations.filter(value => value.agentRef === fact.agent_ref && value.roundId === fact.round_id &&
        value.entryRecordId === fact.entry_record_id && value.runRef === fact.child_run_ref).map(association => ({record, association})));
    if (candidates.length !== 1) return state;
    const {record, association} = candidates[0]!;
    const task = record.snapshot.tasks.find(task => task.id === association.taskId && task.currentAttemptId === association.attemptId);
    const boundary = resolveActivityAnchor(fact.anchor, operations);
    if (!task?.idempotencyKey || !boundary || compare(boundary, previous) < 0) return state;
    if (fact.kind === "started") {
      if (started.has(fact.round_id)) return state;
      started.add(fact.round_id);
    } else if (!started.has(fact.round_id)) return state;
    previous = boundary;
    hidden.add(task.idempotencyKey);
    events.push({boundary, tool: {
      id: `activity:${fact.record_id}`, name: TASK_TOOL_NAME,
      args: JSON.stringify({agentName: record.nativeIds[task.id]}), output: "",
      status: fact.kind === "started" || fact.outcome === "completed" ? "done" : "error",
      startedAt: Date.parse(task.createdAt), elapsedMs: 0,
      agentActivity: {taskCallId: task.idempotencyKey, recordId: fact.record_id, kind: fact.kind,
        ...(fact.kind === "finished" ? {outcome: fact.outcome} : {})},
    }});
  }
  const parts: TurnPart[] = [], turnGroups: TurnPart[][] = [];
  const push = (part: TurnPart, group: number) => {parts.push(part); (turnGroups[group] ??= []).push(part);};
  let cursor: ActivityBoundary = {step: 0, offset: 0}, slice: string | undefined;
  const append = (end: ActivityBoundary) => {
    while (compare(cursor, end) < 0) {
      const part = source[cursor.step]!;
      if (part.type === "text") {
        const limit = cursor.step === end.step ? end.offset : (part.thinking || part.text).length;
        const value = (part.thinking || part.text).slice(cursor.offset, limit);
        if (value) push({...part, contentIndex: operations[cursor.step]!.index, thinking: part.thinking ? value : "", text: part.text ? value : "",
          ...(slice ? {activitySliceId: slice} : {})}, groups[cursor.step]!);
      } else {
        const ids = part.ids.filter(id => !hidden.has(id));
        if (ids.length) push({...part, ids, historyIds: ids.map(() => operations[cursor.step]!.id)}, groups[cursor.step]!);
      }
      cursor = cursor.step === end.step ? end : {step: cursor.step + 1, offset: 0};
    }
  };
  for (const {boundary, tool} of events) {
    append(boundary);
    push({type: "tools", ids: [tool.id]}, groups[Math.min(boundary.step, groups.length - 1)] ?? 0);
    slice = tool.agentActivity!.recordId;
  }
  append({step: operations.length, offset: 0});
  return {...state, tools: [...state.tools.filter(tool => !hidden.has(tool.id)), ...events.map(event => event.tool)],
    turnParts: parts, turnGroups: turnGroups.filter(group => group?.length)};
}
