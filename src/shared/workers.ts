import { z } from "zod";
import { displayToolPath } from "./tool-patch";

export const WORKER_IDS = ["explorer", "reviewer", "tester", "fixer"] as const;
export type WorkerId = (typeof WORKER_IDS)[number];

export const workerIdSchema = z.enum(WORKER_IDS);

export const TASK_TOOL_NAME = "Task";
export const TASK_WAIT_TOOL_NAME = "TaskWait";
export const TASK_LIST_TOOL_NAME = "TaskList";
export const TASK_STOP_TOOL_NAME = "TaskStop";

export const ROOT_TASK_TOOLS = [
  TASK_TOOL_NAME,
  TASK_WAIT_TOOL_NAME,
  TASK_LIST_TOOL_NAME,
  TASK_STOP_TOOL_NAME,
] as const;

export const MAX_ACTIVE_WORKERS = 4;
export const MAX_WORKER_TASKS = 12;
export const MAX_WORKER_REPORT_CHARS = 12_000;
export const MAX_TASK_WAIT_MS = 120_000;
export const DEFAULT_TASK_WAIT_MS = 60_000;

/** Hidden custom message that injects a worker report into the parent turn. */
export const WORKER_REPORT_CUSTOM_TYPE = "bosagent-worker-report";

export const WORKER_READ_TOOLS = ["read", "ls", "find", "grep"] as const;
export const WORKER_VIEW_TOOLS = [...WORKER_READ_TOOLS, "bash"] as const;
export const WORKER_WRITE_TOOLS = [...WORKER_VIEW_TOOLS, "edit", "write"] as const;

export type WorkerDefinition = {
  id: WorkerId;
  name: string;
  /** One line for the Task tool description: when the parent should pick this worker. */
  description: string;
  tools: readonly string[];
  prompt: string;
};

export function isWorkerId(value: string): value is WorkerId {
  return (WORKER_IDS as readonly string[]).includes(value);
}

export function isRootTaskTool(name: string): boolean {
  return (ROOT_TASK_TOOLS as readonly string[]).includes(name);
}

export function isWorkerTaskTool(name: string): boolean {
  return name === TASK_TOOL_NAME;
}

export const taskInputSchema = z.object({
  agent: workerIdSchema,
  task: z.string().trim().min(1).max(20_000),
  description: z.string().trim().min(1).max(180).optional(),
});
export type TaskInput = z.infer<typeof taskInputSchema>;

/** Best-effort parse of a Task tool-card args string for the chat UI. */
export function parseTaskToolArgs(args: string): Partial<TaskInput> & {agentName?: string} {
  try {
    const parsed: unknown = JSON.parse(args);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return {};
    const record = parsed as Record<string, unknown>;
    return {
      ...(typeof record.agentName === "string" ? {agentName: record.agentName} : {}),
      ...(typeof record.agent === "string" ? { agent: record.agent as WorkerId } : {}),
      ...(typeof record.task === "string" ? { task: record.task } : {}),
      ...(typeof record.description === "string"
        ? { description: record.description }
        : {}),
    };
  } catch {
    return {};
  }
}

function parseToolArgs(args?: string): Record<string, unknown> {
  if (!args?.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(args);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return {};
    return parsed as Record<string, unknown>;
  } catch {
    return {};
  }
}

/** Compact "name · relative-path" label for a worker's current tool. */
export function workerToolHeartbeat(
  tool: {
    name: string;
    args?: string;
    patch?: { path?: string };
  },
  cwd?: string | null,
): string {
  const name = tool.name.trim() || "tool";
  const record = parseToolArgs(tool.args);
  const candidates = [
    tool.patch?.path,
    typeof record.path === "string" ? record.path : undefined,
    typeof record.file === "string" ? record.file : undefined,
    typeof record.glob === "string" ? record.glob : undefined,
  ];
  for (const candidate of candidates) {
    if (!candidate?.trim()) continue;
    const relative = displayToolPath(candidate, cwd) ?? candidate.trim();
    if (relative && relative !== ".") return `${name} · ${relative}`;
  }
  if (typeof record.command === "string" && record.command.trim()) {
    const token = record.command
      .trim()
      .split(/\s+/)
      .find((part) => part.includes("/") || part.includes("."));
    if (token) {
      const relative = displayToolPath(token, cwd) ?? token;
      if (relative && relative !== ".") return `${name} · ${relative}`;
    }
  }
  return name;
}

/** Append path-lock exclusive notes so the parent report mentions serialized bash. */
export function formatWorkerReport(
  output: string,
  lockNotes: readonly string[],
): string {
  if (!lockNotes.length || !output.trim()) return output;
  return `${output}\n\n<serialized>\n${lockNotes.join("\n")}\n</serialized>`;
}
