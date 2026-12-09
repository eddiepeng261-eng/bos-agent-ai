import type { SdkProcessBatch, SdkProcessBatchStep } from "../../shared/sdk-process-batch";
import type { HistoryEntry } from "../../shared/workspace";
import type { SdkProcessHistoryRow } from "./process-history";

export type SdkProcessHistoryAnchor = {
  id: string; position: number; parent: string; thread?: string; timestamp: string;
};
export type SdkProcessBatchHistoryRow = SdkProcessHistoryAnchor & { batch: SdkProcessBatch };
export type SdkProcessBatchTurn = {
  anchor: SdkProcessHistoryAnchor;
  turnId: string;
  runRef: string;
  incomplete: boolean;
  outcome?: SdkProcessBatchStep["outcome"];
};
export const processHistoryKey = (parent: string, thread: string | undefined, turnId: string) =>
  `${parent}\0${thread ?? "0"}\0${turnId}`;

/** Unwrap only authenticated-by-the-existing-reader Agent rows. No new source
 * trust policy lives here. The physical position is retained; step indices own
 * ordering, while batch indices and V1 seq independently detect missing data. */
export function expandProcessBatchHistory(
  batches: readonly SdkProcessBatchHistoryRow[],
  positions: Map<string, number>,
): { entries: HistoryEntry[]; rows: SdkProcessHistoryRow[]; turns: Map<string, SdkProcessBatchTurn> } {
  const entries: HistoryEntry[] = [];
  const rows: SdkProcessHistoryRow[] = [];
  const turns = new Map<string, SdkProcessBatchTurn>();
  const groups = new Map<string, SdkProcessBatchHistoryRow[]>();
  for (const row of batches) {
    const key = processHistoryKey(row.parent, row.thread, row.batch.turn_id);
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  for (const [key, group] of groups) {
    group.sort((a, b) => a.batch.batch_index - b.batch.batch_index || a.position - b.position);
    const first = group[0]!;
    const turn: SdkProcessBatchTurn = { anchor: group.reduce((a, b) => a.position <= b.position ? a : b),
      turnId: first.batch.turn_id, runRef: first.batch.run_ref, incomplete: false };
    turns.set(key, turn);
    const byId = new Map<string, string>();
    const byIndex = new Map<number, string>();
    const steps = new Map<number, string>();
    const recordSteps = new Map<string, number>();
    let expected = 1;
    for (const row of group) {
      const batch = row.batch;
      const json = JSON.stringify(batch);
      if (batch.run_ref !== turn.runRef) { turn.incomplete = true; continue; }
      const previous = byId.get(batch.batch_id);
      if (previous !== undefined) {
        if (previous !== json) turn.incomplete = true;
        continue;
      }
      byId.set(batch.batch_id, json);
      if (byIndex.has(batch.batch_index)) { turn.incomplete = true; continue; }
      byIndex.set(batch.batch_index, batch.batch_id);
      if (batch.batch_index !== expected) turn.incomplete = true;
      expected = batch.batch_index + 1;
      for (const step of [...batch.steps].sort((a, b) => a.index - b.index)) {
        const content = JSON.stringify(step);
        const existing = steps.get(step.index);
        if (existing !== undefined) {
          if (existing !== content) turn.incomplete = true;
          continue;
        }
        steps.set(step.index, content);
        if (step.records.some(record => recordSteps.has(record.record_id) && recordSteps.get(record.record_id) !== step.index)) {
          turn.incomplete = true;
          continue;
        }
        for (const record of step.records) recordSteps.set(record.record_id, step.index);
        if (step.outcome !== "completed") {
          // Unknown closure is explicitly incomplete; known stopped/failed
          // outcomes remain distinguishable even without a turn_end record.
          if (step.outcome === "unknown") turn.incomplete = true;
          const rank = { completed: 0, stopped: 1, interrupted: 2, failed: 3, unknown: 4 };
          if (!turn.outcome || rank[step.outcome] > rank[turn.outcome]) turn.outcome = step.outcome;
        }
        for (const record of step.records) rows.push({ ...row, record, stepIndex: step.index, outcome: step.outcome });
        if (step.response) {
          const response = step.response;
          const id = `${row.id}:step:${step.index}`;
          positions.set(id, row.position);
          entries.push({ id, parentId: null, kind: "assistant", label: response.text, text: response.text,
            sdkReplyTo: row.parent, sdkThreadId: row.thread ?? "0", sdkTurnId: batch.turn_id,
            sdkPartIndex: step.index, sdkBatchIndex: response.batch_index, sdkPartId: response.part_id,
            sdkResponseId: response.response_id, timestamp: row.timestamp, depth: 0, canContinue: false });
        }
      }
      for (const record of batch.records) rows.push({ ...row, record });
    }
  }
  return { entries, rows, turns };
}
