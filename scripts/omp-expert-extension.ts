import { readFileSync } from "node:fs";

// A host-created, frozen data file. Expert text never becomes executable code.
export default function (pi: any) {
  const path = process.env.BOSAGENT_OMP_EXPERT_CONTEXT;
  if (!path) throw new Error("Missing frozen expert context");
  const { snapshot } = JSON.parse(readFileSync(path, "utf8"));
  const allowed = new Set<string>(snapshot.toolAllowlist.flatMap((name: string) => name === "ls" || name === "find" ? ["glob"] : [name]));
  const local = new Set(["read", "glob", "grep", "write", "edit", "bash", "powershell"]);
  const aliases: Record<string, string> = { powershell: "bash", eval: "bash", run_scoped_command: "bash", ast_edit: "edit", ast_grep: "grep", find: "grep", debug: "bash", lsp: "edit" };
  const permitted = (name: string) => {
    const operation = aliases[name] ?? name;
    return !allowed.size || !local.has(operation) || allowed.has(operation);
  };
  const restrict = async () => { await pi.setActiveTools(pi.getActiveTools().filter(permitted)); };
  pi.on("session_start", restrict);
  pi.on("before_agent_start", restrict);
  pi.on("tool_call", (event: any) => permitted(event.toolName) ? undefined : { block: true, reason: "当前专家未授权此本地工具。" });
}
