import { opendir, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";

const fileTools = new Set([
  "read", "write", "edit", "glob", "grep", "find", "ls", "bash", "powershell",
  "python", "eval", "ast_grep", "ast_edit", "lsp", "debug", "ida",
  "security_scan", "deliver_resources", "checkpoint", "rewind", "task", "rename_project_folder", "run_scoped_command",
]);
const unavailable = {
  block: true,
  reason: "项目文件夹不可用，无法读取或修改项目文件，也不能执行本地命令。原绑定路径和聊天记录已保留，可以继续普通聊天。不要搜索改名后的目录或重新创建原目录。",
};

/** Applied to Work only. Inspect the saved path, never discover a replacement. */
export default function workspaceGuard(pi: {
  on(name: string, handler: (event: any) => Promise<any>): void;
}) {
  const cwd = process.env.BOSAGENT_BOUND_WORKSPACE;
  const runtimeOnly = process.env.BOSAGENT_WORKSPACE_MISSING === "1";
  if (!cwd || !isAbsolute(cwd)) throw new Error("Missing bound workspace identity");
  const missing = async () => {
    if (runtimeOnly) return true;
    try { return !(await stat(cwd)).isDirectory(); }
    catch { return true; }
  };
  pi.on("tool_call", async event => {
    if (fileTools.has(event.toolName) && await missing()) return unavailable;
    // Native glob treats a denied directory scan as zero matches. Check its
    // explicit local root first so refusal cannot masquerade as an empty folder.
    let path = event.input?.path;
    const hostHome = process.env.BOSAGENT_HOST_HOME;
    const replacement = ["read", "glob", "grep"].includes(event.toolName) &&
      typeof path === "string" && /^~(?:\/|$)/u.test(path) && hostHome && isAbsolute(hostHome)
      ? { ...event.input, path: join(hostHome, path.slice(2)) } : undefined;
    if (replacement) path = replacement.path;
    // OMP's public input replacement runs before approval and persistence, so
    // the displayed/approved arguments match the absolute path actually read.
    if (event.toolName !== "glob" || typeof path !== "string" || !path || /^(?:[a-z]+:|~)/i.test(path)) return replacement ? { input: replacement } : undefined;
    const magic = path.search(/[\[*?{]/u);
    const prefix = magic < 0 ? path : path.slice(0, magic);
    const base = magic < 0 ? path : prefix.endsWith("/") ? prefix : dirname(prefix || ".");
    try {
      const target = resolve(process.cwd(), base);
      if (!(await stat(target)).isDirectory()) return replacement ? { input: replacement } : undefined;
      const directory = await opendir(target);
      try { await directory.read(); } finally { await directory.close(); }
      return replacement ? { input: replacement } : undefined;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "unknown";
      return { block: true, reason: `无法读取搜索目录（${code}）。这不是“没有匹配文件”。请报告实际错误，不要仅凭权限错误认定 macOS TCC，也不要换工具绕过拒绝。` };
    }
  });
  pi.on("before_subagent_spawn", async () => await missing() ? unavailable : undefined);
  pi.on("before_agent_start", async event => await missing()
    ? { systemPrompt: [...event.systemPrompt, unavailable.reason,
        "The process working directory is private runtime storage, not the bound project. Do not use it as a substitute project."] }
    : undefined);
}
