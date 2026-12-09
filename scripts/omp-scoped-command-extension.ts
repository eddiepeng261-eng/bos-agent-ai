import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { createHostExtensionBridge } from "./omp-extension-bridge";

const schema = z.object({
  command: z.string().min(1).max(100_000),
  cwd: z.string().min(1).max(4096),
  writePaths: z.array(z.string().min(1).max(4096)).max(32),
  ports: z.array(z.number().int().min(1).max(65535)).max(32),
}).strict();

/** Executes only the exact call approved by Main, outside the application sandbox after explicit approval. */
export default function (pi: any) {
  if (process.env.BOSAGENT_PERMISSION_PROFILE !== "default") return;
  const bridge = createHostExtensionBridge({
    url: process.env.BOSAGENT_SCOPED_COMMAND_URL,
    token: process.env.BOSAGENT_SCOPED_COMMAND_TOKEN,
    directory: process.env.BOSAGENT_SCOPED_COMMAND_SESSION_DIRECTORY,
    invalidMessage: "Invalid scoped command binding",
  });
  if (!bridge) return;
  pi.registerFileWriteFallback(async (request: { dst: string; content: string; sessionId?: string }, ctx: any) => {
    try {
      if (!ctx.ui || ctx.hasUI === false || !request.sessionId ||
          request.sessionId !== ctx.sessionManager.getSessionId() ||
          !bridge.isOwningMainSession(ctx) ||
          typeof request.dst !== "string" || typeof request.content !== "string") return false;
      const bytes = Buffer.byteLength(request.content);
      if (bytes > 4_000_000) {
        ctx.ui.notify?.("工作区外单文件授权目前最多支持 4 MB。请检查目标文件，再决定如何继续。", "warning");
        return false;
      }
      const toolCallId = `scoped-file-${randomUUID()}`;
      const params = { path: request.dst, hash: createHash("sha256").update(request.content).digest("hex"), bytes };
      const selected = await ctx.ui.select("允许写入工作区外文件？", ["Approve", "Deny"], {
        bosagentApproval: { toolCallId, toolName: "scoped_file_write", toolArgs: JSON.stringify(params), providerSafety: false },
      });
      if (selected !== "Approve") return false;
      const response = await bridge.postJson(
        "/write",
        { toolCallId, path: request.dst, content: request.content },
        { timeoutMs: 35_000 },
      );
      if (!response.ok) {
        ctx.ui.notify?.("文件写入未完成或结果无法确认。请先检查目标文件，再决定是否重试。", "warning");
        return false;
      }
      return (await response.json()).written === true;
    } catch {
      ctx.ui?.notify?.("文件写入未完成或结果无法确认。请先检查目标文件，再决定是否重试。", "warning");
      return false;
    }
  });
  pi.registerTool({
    name: "run_scoped_command", label: "Run command with additional permissions", approval: "exec", loadMode: "essential",
    description: "Use when the task needs access beyond the workspace sandbox. This exact command and cwd are reviewed under the current approval mode. After approval the command and subprocesses run outside the BosAgent sandbox with current user OS permissions, including file and network access. writePaths and ports are intent hints, not restrictions; pass empty arrays if unknown. Runs non-interactively without a terminal, for at most 30 minutes. On stop the app attempts to kill the process group; detached children may survive. Do not retry if prior side effects are uncertain; inspect first. No administrator permission is automatically granted. Never use for Ask or Plan.",
    parameters: z.toJSONSchema(schema, { io: "input" }),
    async execute(toolCallId: string, raw: unknown, signal: AbortSignal | undefined, _update: unknown, ctx: any) {
      const fail = (message: string) => ({ content: [{ type: "text", text: message }], isError: true });
      try {
        if (!bridge.isOwningMainSession(ctx))
          return fail("Scoped command unavailable for this session.");
        const params = schema.parse(raw);
        const response = await bridge.postJson("/execute", { toolCallId, ...params }, { signal });
        const result = await response.json();
        if (!response.ok) return fail("Scoped command failed or its approval is no longer available. Do not retry without checking for side effects.");
        return { content: [{ type: "text", text: `${result.output}\nExit code: ${result.exitCode ?? "unknown"}${result.signal ? `; signal: ${result.signal}` : ""}` }],
          isError: result.exitCode !== 0, details: { exitCode: result.exitCode, signal: result.signal } };
      } catch { return fail("Scoped command result unavailable. Check for side effects before retrying."); }
    },
  });
}
