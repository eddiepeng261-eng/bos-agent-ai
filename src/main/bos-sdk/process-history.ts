import type { HistoryEntry } from "../../shared/workspace";
import type { SdkMessageView } from "./message-history";
import type { ActivityOperation } from "./activity-anchor";
import { bindProcessPositions } from "./process-position-history";
import { readActivityHistory, projectProcessActivities } from "./activity-history";
import type { SdkProcessMessage } from "../../shared/sdk-process-message";
import { restoreToolDetails } from "./process-tool-details";
import { expandProcessBatchHistory, processHistoryKey, type SdkProcessBatchHistoryRow, type SdkProcessHistoryAnchor } from "./process-batch-history";
import type { SdkProcessBatchStep } from "../../shared/sdk-process-batch";

export type SdkProcessHistoryRow = {
  id: string;
  position: number;
  parent: string;
  thread?: string;
  timestamp: string;
  record: SdkProcessMessage;
  stepIndex?: number;
  outcome?: SdkProcessBatchStep["outcome"];
};

export { responseMetadata } from "../../shared/sdk-response-message";

export function mergeProcessHistory(
  entries: HistoryEntry[],
  rows: SdkProcessHistoryRow[],
  positions: Map<string, number>,
  batchRows: readonly SdkProcessBatchHistoryRow[] = [],
  messages: readonly SdkMessageView[] = [],
): HistoryEntry[] {
  if (!rows.length && !batchRows.length) return entries;
  const activities = readActivityHistory(messages);
  const expanded = expandProcessBatchHistory(batchRows, positions);
  rows = [...bindProcessPositions(rows, messages), ...expanded.rows];
  entries.push(...expanded.entries);
  const groups = new Map<string, SdkProcessHistoryRow[]>();
  for (const row of rows) {
    const key = processHistoryKey(row.parent, row.thread, row.record.turn_id);
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  for (const key of expanded.turns.keys()) if (!groups.has(key)) groups.set(key, []);
  const orderedGroups = [...groups].map(([key, rows]) => {
    const batch = expanded.turns.get(key);
    const firstRow = rows.length ? rows.reduce((a, b) => a.position <= b.position ? a : b) : undefined;
    const first: SdkProcessHistoryAnchor = batch && (!firstRow || batch.anchor.position < firstRow.position)
      ? batch.anchor : firstRow!;
    return { rows, first, batch, turnId: batch?.turnId ?? firstRow!.record.turn_id,
      runRef: batch?.runRef ?? firstRow!.record.run_ref };
  }).sort((a, b) => a.first.position - b.first.position);
  const users = new Map(entries.filter(entry => entry.kind === "user").map(entry => [entry.id, entry]));
  const nextStarts = new Map<string, { parent: string; turn: string; userPosition: number }[]>();
  for (const {first, turnId, rows, batch} of orderedGroups) {
    const user = users.get(first.parent);
    const userPosition = user === undefined ? undefined : positions.get(user.id);
    if (userPosition === undefined || !(rows.some(row => row.position > userPosition) || (batch && batch.anchor.position > userPosition))) continue;
    const thread = first.thread ?? "0";
    nextStarts.set(thread, [...(nextStarts.get(thread) ?? []), {parent: first.parent, turn: turnId, userPosition}]);
  }
  const placedChildren = new Set<string>();
  const projectedPositions = new Map<string, number>();
  for (const [groupIndex, {rows: group, first, turnId, runRef, batch}] of orderedGroups.entries()) {
    group.sort((a, b) => a.record.seq - b.record.seq || a.position - b.position);
    const byId = new Map<string, string>();
    const parts = new Map<
      number,
      {
        id: string;
        thinking: string;
        text: string;
        position: number;
        messageId?: string;
        /** 该 part 所属 SDK 行的写入时刻；缺省时不冒充本轮起点。 */
        timestamp?: string;
      }
    >();
    const tools = new Map<string, NonNullable<HistoryEntry["tool"]>>();
    const toolTimes = new Map<string, { startedAt: number }>();
    const toolPositions = new Map<string, number>();
    const thinkingSequence = new Map<number, number>();
    const toolSequence = new Map<string, number>();
    const toolIndices = new Map<string, number>();
    const toolOutcomes = new Map<string, SdkProcessBatchStep["outcome"]>();
    let expected = 1;
    let incomplete = batch?.incomplete ?? false;
    let terminalSeen = false;
    const details: Extract<SdkProcessMessage, { kind: "tool_detail" }>[] = [];
    let state: NonNullable<HistoryEntry["processState"]> = "unknown";
    for (const { record, position, stepIndex, outcome, timestamp } of group) {
      const json = JSON.stringify(record);
      const previous = byId.get(record.record_id);
      if (previous !== undefined) {
        if (previous !== json) {
          incomplete = true;
          // Keep contradictory detail evidence for the existing field restorer,
          // which refuses to display a conflicting field as a complete value.
          if (record.kind === "tool_detail" && record.run_ref === runRef) details.push(record);
        }
        continue;
      }
      byId.set(record.record_id, json);
      if (record.run_ref !== runRef) {
        incomplete = true;
        continue;
      }
      if (record.kind === "tool_detail") {
        details.push(record);
        continue;
      }
      if (record.seq !== expected) incomplete = true;
      if (record.seq < expected) continue;
      expected = record.seq + 1;
      if (!incomplete && record.kind === "state") state = record.state;
      if (record.kind === "turn_end") {
        terminalSeen = true;
        if (!incomplete) state = record.outcome;
      }
      if (record.kind === "tool") {
        const tool = tools.get(record.tool_call_id);
        if (record.phase === "start") {
          if (tool) incomplete = true;
          else {
            toolPositions.set(record.tool_call_id, position);
            toolSequence.set(record.tool_call_id, record.seq);
            if (stepIndex !== undefined) toolIndices.set(record.tool_call_id, stepIndex);
            if (outcome) toolOutcomes.set(record.tool_call_id, outcome);
            const startedAt = Date.parse(timestamp) || Date.parse(first.timestamp) || 0;
            toolTimes.set(record.tool_call_id, { startedAt });
            tools.set(record.tool_call_id, {
              id: `sdk-process:${first.id}:${record.tool_call_id}`,
              name: record.name ?? "tool",
              args: "",
              ...(record.summary !== undefined ? { summary: record.summary } : {}),
              output: "",
              status: "pending",
              startedAt,
              elapsedMs: 0,
            });
          }
        } else if (tool && tool.status === "pending") {
          const result = toolOutcomes.get(record.tool_call_id);
          tool.status = result === "failed" || record.phase === "error" ? "error"
            : result && result !== "completed" ? "unknown" : "done";
          // SDK 行时刻是该操作真实结束时间；与开始行相减才是这次调用的耗时。
          const endedAt = Date.parse(timestamp);
          const startedAt = toolTimes.get(record.tool_call_id)?.startedAt;
          if (Number.isFinite(endedAt) && startedAt && endedAt > startedAt)
            tool.elapsedMs = endedAt - startedAt;
        } else incomplete = true;
      }
      if (record.kind === "thinking") {
        const index = stepIndex ?? record.part_index;
        const existing = parts.get(index);
        if (existing && existing.id !== record.part_id) {
          incomplete = true;
          continue;
        }
        const part = existing ?? {
          id: record.part_id,
          messageId: record.response_id,
          thinking: "",
          text: "",
          position,
        };
        // 思考由多条增量拼成；结束时刻取最后一条增量所在行。
        const thoughtAt = Date.parse(timestamp);
        if (Number.isFinite(thoughtAt) &&
            !(part.timestamp && Date.parse(part.timestamp) >= thoughtAt))
          part.timestamp = timestamp;
        part.thinking += record.delta;
        if (!thinkingSequence.has(index)) thinkingSequence.set(index, record.seq);
        parts.set(index, part);
      }
    }
    if (restoreToolDetails(tools, details)) incomplete = true;
    const answers = entries
      .filter(
        (entry) =>
          entry.kind === "assistant" &&
          entry.sdkReplyTo === first.parent &&
          entry.sdkThreadId === (first.thread ?? "0") &&
          entry.sdkTurnId === turnId,
      )
      .sort(
        (a, b) =>
          a.sdkPartIndex! - b.sdkPartIndex! ||
          a.sdkBatchIndex! - b.sdkBatchIndex!,
      );
    const accepted: HistoryEntry[] = [];
    const batches = new Map<
      number,
      { partId?: string; responseId?: string; next: number }
    >();
    for (const answer of answers) {
      const index = answer.sdkPartIndex!;
      const existing = parts.get(index);
      if (existing?.thinking) {
        incomplete = true;
        continue;
      }
      const batch = batches.get(index) ?? {
        partId: answer.sdkPartId,
        responseId: answer.sdkResponseId,
        next: 1,
      };
      if (
        answer.sdkPartId !== batch.partId ||
        answer.sdkResponseId !== batch.responseId
      ) {
        incomplete = true;
        continue;
      }
      if (answer.sdkBatchIndex !== batch.next) {
        incomplete = true;
        if (answer.sdkBatchIndex! < batch.next) continue;
      }
      batch.next = answer.sdkBatchIndex! + 1;
      batches.set(index, batch);
      const part = existing ?? {
        id: answer.sdkPartId ?? answer.id,
        messageId: answer.sdkResponseId,
        thinking: "",
        text: "",
        position: positions.get(answer.id) ?? first.position,
      };
      // 续写分片共享同一 part；结束时刻取最新一条已确认分片。
      const answeredAt = Date.parse(answer.timestamp);
      if (Number.isFinite(answeredAt) &&
          !(part.timestamp && Date.parse(part.timestamp) >= answeredAt))
        part.timestamp = answer.timestamp;
      part.text += answer.text;
      parts.set(index, part);
      accepted.push(answer);
    }
    if (!terminalSeen) {
      const lastReply = answers.length
        ? Math.max(...answers.map(answer => positions.get(answer.id) ?? first.position))
        : undefined;
      const laterThinking = lastReply !== undefined && group.some(
        row => row.record.kind === "thinking" && row.position > lastReply,
      );
      const lastPosition = lastReply ?? Math.max(...group.map(row => row.position));
      if (!laterThinking && (nextStarts.get(first.thread ?? "0") ?? []).some(next =>
        next.parent !== first.parent && next.turn !== turnId && next.userPosition > lastPosition,
      ))
        incomplete = true;
    }
    for (const answer of accepted) entries.splice(entries.indexOf(answer), 1);
    const ordered = [...parts.entries()].sort(([a], [b]) => a - b);
    const text = ordered.map(([, part]) => part.text).join("");
    const thinking = ordered.map(([, part]) => part.thinking).join("");
    // Batch step indices own logical order, independently of commit seq.
    // Only legacy tools without a shared index use seq/SDK position placement.
    const turnParts: NonNullable<HistoryEntry["turnParts"]> = [];
    const partPositions: number[] = [];
    const activityOperations: ActivityOperation[] = [];
    const toolSlots = new Map<number, string[]>();
    let previousSlot = 0;
    const orderedTools = [...tools.entries()].sort(([a], [b]) =>
      toolIndices.has(a) && toolIndices.has(b) ? toolIndices.get(a)! - toolIndices.get(b)! : toolSequence.get(a)! - toolSequence.get(b)!);
    for (const [callId, tool] of orderedTools) {
      const stepIndex = toolIndices.get(callId);
      let slot: number;
      if (stepIndex !== undefined) {
        const next = ordered.findIndex(([index]) => index > stepIndex);
        slot = next < 0 ? ordered.length : next;
      } else {
        const seq = toolSequence.get(callId)!;
        let lower = previousSlot;
        let upper = ordered.length;
        for (const [slot, [index]] of ordered.entries()) {
          const thinkingSeq = thinkingSequence.get(index);
          if (thinkingSeq === undefined) continue;
          if (thinkingSeq < seq) lower = Math.max(lower, slot + 1);
          else upper = Math.min(upper, slot);
        }
        const physical = ordered.findIndex(([, part]) => part.position > toolPositions.get(callId)!);
        slot = Math.max(lower, Math.min(upper, physical < 0 ? ordered.length : physical));
        if (lower > upper) incomplete = true;
      }
      previousSlot = slot;
      toolSlots.set(slot, [...(toolSlots.get(slot) ?? []), tool.id]);
    }
    for (let slot = 0; slot <= ordered.length; slot++) {
      const ids = toolSlots.get(slot);
      for (const id of ids ?? []) {
        turnParts.push({ type: "tools", ids: [id] });
        const call = [...tools.entries()].find(([, tool]) => tool.id === id)?.[0];
        activityOperations.push({kind: "tool", id: call ?? id});
        partPositions.push(call ? toolPositions.get(call) ?? first.position : first.position);
      }
      const item = ordered[slot];
      if (item) {
        const [contentIndex, part] = item;
        turnParts.push({ type: "text", text: part.text, thinking: part.thinking, contentIndex,
          ...(part.messageId ? {messageId: part.messageId} : {}),
          ...(part.timestamp ? {timestamp: part.timestamp} : {}) });
        activityOperations.push({kind: part.thinking ? "thinking" : "text", id: part.id, text: part.thinking || part.text});
        partPositions.push(part.position);
      }
    }
    if (batch?.outcome && !terminalSeen) state = batch.outcome;
    if (
      state === "completed" &&
      [...tools.values()].some((tool) => tool.status === "pending")
    )
      incomplete = true;
    for (const [callId, tool] of tools) {
      if (tool.status === "pending") {
        if (toolOutcomes.has(callId)) incomplete = true;
        tool.status = toolOutcomes.get(callId) === "failed" ? "error" : "unknown";
      }
    }
    const toolRows: HistoryEntry[] = orderedTools.map(([callId, tool]) => ({
      id: tool.id,
      parentId: first.id,
      kind: "toolResult",
      label: tool.name,
      text: "",
      tool,
      sdkToolCallId: callId,
      sdkReplyTo: first.parent,
      timestamp: first.timestamp,
      depth: 0,
      sdkTurnId: turnId,
      sdkRunId: runRef,
    }));
    const entry: HistoryEntry = {
      id: first.id,
      parentId: null,
      kind: "assistant",
      label: text,
      text,
      thinking,
      sdkReplyTo: first.parent,
      sdkThreadId: first.thread ?? "0",
      sdkTurnId: turnId,
      sdkRunId: runRef,
      sdkResponseIds: [...new Set(accepted.flatMap(answer => answer.sdkResponseId ? [answer.sdkResponseId] : []))],
      processState: incomplete ? "unknown" : state,
      processIncomplete: incomplete,
      stopped: state === "stopped",
      turnParts,
      timestamp: first.timestamp,
      depth: 0,
    };
    const parentIndex = entries.findIndex(
      (item) => item.kind === "user" && item.id === first.parent,
    );
    let insertAt =
      parentIndex < 0
        ? entries.findIndex(
            (item) => (positions.get(item.id) ?? Infinity) > first.position,
          )
        : parentIndex + 1;
    if (insertAt < 0) insertAt = entries.length;
    while (
      insertAt < entries.length &&
      ((entries[insertAt].kind === "assistant" && entries[insertAt].sdkReplyTo === first.parent) ||
        placedChildren.has(entries[insertAt].id)) &&
      (projectedPositions.get(entries[insertAt].id) ?? positions.get(entries[insertAt].id) ?? Infinity) <= first.position
    )
      insertAt++;
    const parentPosition = positions.get(first.parent);
    const lastPosition = Math.max(first.position, ...group.map(row => row.position), ...accepted.map(row => positions.get(row.id) ?? first.position));
    const nextUserPosition = parentPosition === undefined ? undefined : Math.min(Infinity, ...entries
      .filter(item => item.kind === "user" && (positions.get(item.id) ?? -Infinity) > parentPosition)
      .map(item => positions.get(item.id)!));
    const nextTurnPosition = Math.min(Infinity, ...orderedGroups.slice(groupIndex + 1)
      .filter(next => next.first.parent === first.parent && (next.first.thread ?? "0") === (first.thread ?? "0"))
      .map(next => next.first.position));
    const children = parentPosition === undefined ? [] : entries.filter(item => item.sdkSubagent && !placedChildren.has(item.id) &&
      (positions.get(item.id) ?? -Infinity) > parentPosition && (positions.get(item.id) ?? Infinity) <= lastPosition &&
      (positions.get(item.id) ?? Infinity) < (nextUserPosition ?? Infinity) && (positions.get(item.id) ?? Infinity) < nextTurnPosition)
      .sort((a, b) => positions.get(a.id)! - positions.get(b.id)!);
    const sourceIds = [...group.map(row => row.id), ...batchRows.filter(row =>
      processHistoryKey(row.parent, row.thread, row.batch.turn_id) === processHistoryKey(first.parent, first.thread, turnId)).map(row => row.id),
      ...accepted.filter(answer => !batchRows.some(row => answer.id === `${row.id}:step:${answer.sdkPartIndex}`)).map(answer => answer.id)];
    // Legacy tool seq/SDK positions describe commits, not native operation order.
    // Keep legacy child/status rows unless every tool has an explicit step index.
    const nativeIndices = [...parts.keys(), ...toolIndices.values()];
    const indexedTools = [...tools.keys()].every(id => toolIndices.has(id)) &&
      new Set(nativeIndices).size === nativeIndices.length;
    const projection = indexedTools
      ? projectProcessActivities(entry, activityOperations, activities, messages, entries, children, sourceIds)
      : null;
    if (projection) {
      for (const child of projection.children) {
        placedChildren.add(child.id);
        const index = entries.indexOf(child);
        if (index < insertAt) insertAt--;
        entries.splice(index, 1);
      }
      entries.splice(insertAt, 0, ...projection.segments, ...toolRows);
      continue;
    }
    if (!children.length || !turnParts.length) {
      for (const child of children) placedChildren.add(child.id);
      entries.splice(insertAt, 0, entry, ...toolRows);
      continue;
    }
    for (const child of children) {
      placedChildren.add(child.id);
      const index = entries.indexOf(child);
      if (index < insertAt) insertAt--;
      entries.splice(index, 1);
    }
    const segments: HistoryEntry[] = [];
    let offset = 0;
    const appendParts = (end: number) => {
      if (end <= offset) return;
      const slice = turnParts.slice(offset, end);
      const text = slice.flatMap(part => part.type === "text" ? [part.text] : []).join("");
      const thinking = slice.flatMap(part => part.type === "text" ? [part.thinking] : []).join("");
      const segmentId = offset === 0 ? entry.id : `${entry.id}:segment:${offset}`;
      projectedPositions.set(segmentId, partPositions[offset] ?? first.position);
      segments.push({...entry, id: segmentId,
        text, label: text, thinking, turnParts: slice, stopped: end === turnParts.length && entry.stopped});
      offset = end;
    };
    for (const child of children) {
      const position = positions.get(child.id)!;
      let boundary = offset;
      while (boundary < partPositions.length && partPositions[boundary]! < position) boundary++;
      appendParts(boundary);
      segments.push(child);
    }
    appendParts(turnParts.length);
    entries.splice(insertAt, 0, ...segments, ...toolRows);
  }
  return entries;
}
