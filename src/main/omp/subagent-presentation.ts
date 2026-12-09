import { createHash } from "node:crypto";
import { initialAgentState, type AgentState, type ToolCard } from "../../shared/agent.js";
import {
  taskIsTerminal,
  type OrchestrationSnapshot,
} from "../../shared/orchestration.js";
import { TASK_TOOL_NAME } from "../../shared/workers.js";
import type { HistoryEntry, Workspace } from "../../shared/workspace.js";

interface SubagentPresentationRecord {
  call: string;
  snapshot: OrchestrationSnapshot;
  outputs: Record<string, string>;
  tools: Record<string, string>;
  agentNames?: Record<string, string>;
  nativeIds?: Record<string, string>;
}

/** One durable child task as the same Task card the live projection shows. */
function projectedTaskTools(
  record: SubagentPresentationRecord,
  native: ToolCard,
): ToolCard[] {
  return record.snapshot.tasks.map((task) => ({
    ...native,
    id: task.idempotencyKey!,
    name: TASK_TOOL_NAME,
    args: JSON.stringify({
      agent: record.agentNames?.[task.id] ?? task.workerId ?? "task",
      agentName: record.nativeIds?.[task.id],
      task: task.objective,
      description: task.title,
    }),
    output: record.outputs[task.id] ?? "",
    status:
      task.status === "succeeded"
        ? "done"
        : taskIsTerminal(task.status)
          ? "error"
          : "running",
    startedAt: Date.parse(task.createdAt),
    elapsedMs: Math.max(
      0,
      Date.parse(task.updatedAt) - Date.parse(task.createdAt),
    ),
  }));
}

/**
 * SDK process records replace the provider call ID with a per-turn hash, so a
 * persisted Task card is matched through the same derivation the runtime uses.
 */
function sdkProcessToolCallId(turnId: string, callId: string): string {
  return (
    "tool:" +
    createHash("sha256").update(turnId).update("\0").update(callId).digest("hex")
  );
}

function isTaskToolName(name: string): boolean {
  return name === "task" || name === TASK_TOOL_NAME;
}

/** Tool execution can precede the assistant message that owns its position.
 * Derive missing references from real tool cards on every publication; never
 * store a second transcript or turn a progress-only placeholder into a call.
 * Native message ordering wins as soon as it supplies the reference.
 */
function withChildToolParts(state: AgentState, taskId: string): AgentState {
  const appendMissing = (parts: AgentState["turnParts"]) => {
    const referenced = new Set(parts.flatMap(part => part.type === "tools" ? part.ids : []));
    const ids = state.tools.filter(tool => tool.id !== taskId && !referenced.has(tool.id)).map(tool => tool.id);
    return ids.length ? [...parts, { type: "tools" as const, ids }] : parts;
  };
  const turnParts = appendMissing(state.turnParts);
  const grouped = state.turnGroups.flat();
  const withMissingGroups = appendMissing(grouped);
  // Unknown message boundaries remain a separate display group until native
  // messages supply them. Preserve all text when no groups were supplied.
  const turnGroups = !state.turnGroups.length && withMissingGroups !== grouped
    ? [turnParts]
    : withMissingGroups !== grouped
      ? [...state.turnGroups, withMissingGroups.slice(grouped.length)]
      : state.turnGroups;
  return turnParts === state.turnParts && turnGroups === state.turnGroups
    ? state : { ...state, turnParts, turnGroups };
}

/** Read-only views of the durable task projection; live transcripts keep ownership. */
export function decorateSubagentState(
  records: readonly SubagentPresentationRecord[],
  state: AgentState,
): AgentState {
  const child = records.flatMap(record => record.snapshot.tasks).find(task => task.sessionId === state.sessionId);
  if (child) state = withChildToolParts(state, child.id);
  const replacements = new Map<string, AgentState["tools"]>();
  for (const record of records.filter(
    (record) =>
      record.snapshot.workflow.rootSessionId === state.sessionId &&
      record.snapshot.tasks.length,
  )) {
    const native = state.tools.find((tool) => tool.id === record.call);
    if (!native) continue;
    replacements.set(record.call, projectedTaskTools(record, native));
  }
  if (!replacements.size) return state;
  const replacePart = (part: (typeof state.turnParts)[number]) => {
    if (part.type !== "tools") return part;
    const ids: string[] = [];
    const historyIds: string[] = [];
    for (const [index, id] of part.ids.entries()) {
      const historyId = part.historyIds?.[index] ?? id;
      const projected = replacements.get(id);
      if (!projected) {
        ids.push(id);
        historyIds.push(historyId);
        continue;
      }
      for (const tool of projected) {
        ids.push(tool.id);
        historyIds.push(historyId);
      }
    }
    return { ...part, ids, historyIds };
  };
  return {
    ...state,
    tools: state.tools.flatMap((tool) => replacements.get(tool.id) ?? [tool]),
    turnParts: state.turnParts.map(replacePart),
    turnGroups: state.turnGroups.map((group) => group.map(replacePart)),
  };
}

export function subagentStates(
  records: readonly SubagentPresentationRecord[],
  root: string,
  liveState?: (sessionId: string) => AgentState,
): AgentState[] {
  return records
    .filter((record) => record.snapshot.workflow.rootSessionId === root)
    .flatMap((record) =>
      record.snapshot.tasks.map((task) => {
        const live = task.sessionId ? liveState?.(task.sessionId) : undefined;
        if (
          live &&
          (live.turnParts.length > 0 ||
            live.tools.some((tool) => tool.id !== task.id))
        )
          return withChildToolParts(live, task.id);
        const tool = record.tools[task.id];
        const toolStatus =
          task.status === "succeeded"
            ? ("done" as const)
            : taskIsTerminal(task.status)
              ? ("error" as const)
              : ("running" as const);
        return {
          ...initialAgentState(),
          sessionId: task.sessionId,
          // Once seeded, only the transcript owner advances this sequence.
          // Wall-clock progress revisions would make subsequent tool frames
          // appear stale to the renderer (timestamp vs. increment-by-one).
          sequence: live?.sequence ?? Date.parse(task.updatedAt),
          status:
            task.status === "succeeded"
              ? ("settled" as const)
              : task.status === "failed"
                ? ("failed" as const)
                : taskIsTerminal(task.status)
                  ? ("stopped" as const)
                  : ("running" as const),
          busy: !taskIsTerminal(task.status),
          text: record.outputs[task.id] ?? "",
          tools: tool
            ? [
                {
                  id: task.id,
                  name: tool,
                  args: "",
                  output: record.outputs[task.id] ?? "",
                  status: toolStatus,
                  startedAt: Date.parse(task.createdAt),
                  elapsedMs: Math.max(
                    0,
                    Date.parse(task.updatedAt) - Date.parse(task.createdAt),
                  ),
                },
              ]
            : [],
        };
      }),
    );
}

/**
 * A restart keeps the durable child cards but loses the live Task tool frame.
 * The persisted Task card becomes the same per-child entry the running turn
 * shows, so the main conversation keeps its Agent rows and detail entry.
 */
export function decorateSubagentHistory(
  records: readonly SubagentPresentationRecord[],
  entries: readonly HistoryEntry[],
): HistoryEntry[] {
  let changed = false;
  const decorated = entries.map((entry) => {
    const tool = entry.tool;
    if (!tool || tool.subagentTools?.length || !isTaskToolName(tool.name))
      return entry;
    const record = records.find(
      (record) =>
        record.snapshot.tasks.length > 0 &&
        (record.call === tool.id ||
          (!!entry.sdkTurnId &&
            !!entry.sdkToolCallId &&
            entry.sdkToolCallId ===
              sdkProcessToolCallId(entry.sdkTurnId, record.call))),
    );
    if (!record) return entry;
    changed = true;
    return {
      ...entry,
      tool: {
        ...tool,
        name: TASK_TOOL_NAME,
        subagentTools: projectedTaskTools(record, tool),
      },
    };
  });
  return changed ? decorated : (entries as HistoryEntry[]);
}

export function decorateSubagentWorkspace(
  records: readonly SubagentPresentationRecord[],
  workspace: Workspace,
): Workspace {
  const current = workspace.current;
  if (!current) return workspace;
  const owned = records.filter(
    (record) => record.snapshot.workflow.rootSessionId === current.summary.id,
  );
  return {
    ...workspace,
    current: {
      ...current,
      tree: decorateSubagentHistory(owned, current.tree),
      branch: decorateSubagentHistory(owned, current.branch),
    },
  };
}
