import type { AgentStateView } from "../../shared/agent";
import { workRequestStatus, workRunStatus } from "./work-status-copy";

type Activity = "editing" | "exploring" | "searching" | "runningCommand" | "browsing" | "delegating" | "planning" | "working";

/** Exact known tools only. A plugin's suffix is not proof of its behavior. */
export function workToolActivity(name: string): Activity {
  const normalized = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (["edit", "editfile", "applypatch", "patch", "write", "writefile", "createfile"].includes(normalized)) return "editing";
  if (["read", "readfile", "fileread", "glob", "list", "listfiles", "findfiles"].includes(normalized)) return "exploring";
  if (["grep", "rg", "search", "searchfiles", "websearch", "searchquery"].includes(normalized)) return "searching";
  if (["bash", "shell", "exec", "execcommand", "runcommand", "terminal"].includes(normalized)) return "runningCommand";
  if (["fetch", "http", "browser"].includes(normalized)) return "browsing";
  if (["task", "subagent", "fork", "forkagent", "forktask", "forksession"].includes(normalized)) return "delegating";
  if (normalized === "todowrite") return "planning";
  return "working";
}
/** Derive current-run presentation. No clock, accumulation or guessed diff. */
export function summarizeWorkActivity(agent: AgentStateView) {
  const tools = agent.runId && agent.status !== "compacting" ? [...new Map(agent.tools.map(tool => [tool.id, tool])).values()] : [];
  let explored = 0;
  let searches = 0;
  for (const tool of tools) {
    if (tool.status !== "done") continue;
    if (workToolActivity(tool.name) === "exploring") explored += 1;
    if (workToolActivity(tool.name) === "searching") searches += 1;
  }
  const pending = tools.some(tool => tool.status === "pending");
  const running = [...tools].reverse().find(tool => tool.status === "running");
  const action = ["stopping", "stopped", "failed", "settled", "idle"].includes(agent.status)
    ? workRunStatus(agent.status, agent.ui)
    : agent.ui.length || pending || agent.status === "waiting_input"
    ? workRequestStatus(agent.ui, pending)
    : agent.status !== "running" ? workRunStatus(agent.status, agent.ui)
    : running ? `workStatus.${workToolActivity(running.name)}`
    : agent.thinkingStartedAt !== null ? "workStatus.thinking" : "workStatus.working";
  const active = agent.status === "starting" || (agent.busy && ["running", "retrying", "compacting"].includes(agent.status));
  const animate = active && !agent.ui.length && !pending;
  return { explored, searches, action, animate, hasEdits: tools.some(tool => workToolActivity(tool.name) === "editing" && ["running", "done"].includes(tool.status)) };
}
