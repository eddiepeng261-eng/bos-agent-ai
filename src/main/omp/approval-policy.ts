import { bashRisk } from "./bash-approval-policy.js";
import { isRemoteSshPath } from "./public-network-command.js";
import { z } from "zod";
import type { ToolCard } from "../../shared/agent.js";
import {
  LOCAL_TOOL_RISKS,
  type LocalToolRisk,
  type LocalToolRiskResult,
} from "../../shared/permissions.js";
import { isGenerateImageToolCard } from "../../shared/generated-image.js";
import { scheduledManagementParamsSchema } from "../../shared/scheduled-management-tool.js";
import { ompMutationDeletes, ompMutationPaths } from "../../shared/omp-mutation-paths.js";
import { cuaActionMutates, cuaComputerParamsSchema } from "../../shared/cua-computer.js";

const evalArgsSchema = z.object({
  language: z.enum(["js", "py"]),
  code: z.string().trim().min(1).max(100_000),
  title: z.string().optional(),
  timeout: z.number().finite().nonnegative().optional(),
  reset: z.boolean().optional(),
}).strict();

export { isSafeReadOnlyBashCommand } from "./bash-approval-policy.js";
export type { ApprovalScope } from "../../shared/permissions.js";

function parseBashArgs(raw: string): string | null {
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const command = (value as { command?: unknown }).command;
    return typeof command === "string" && command.trim() ? command : null;
  } catch {
    return null;
  }
}

function result(
  risk: LocalToolRisk,
  rememberable: boolean,
  reason?: string,
): LocalToolRiskResult {
  if (!LOCAL_TOOL_RISKS.includes(risk)) throw new Error("invalid local tool risk");
  const reasonCode = risk === "critical" ? "critical" : risk === "sensitive" ? "sensitive" : risk === "unclassified" ? "analysis-unavailable" : undefined;
  return { risk, rememberable, ...(reason ? { reason } : {}), ...(reasonCode ? { reasonCode } : {}) };
}

function isScheduledTaskList(raw: string): boolean {
  try {
    const parsed = scheduledManagementParamsSchema.safeParse(JSON.parse(raw));
    return parsed.success && parsed.data.action === "list";
  } catch {
    return false;
  }
}

function hasRemoteSshReadPath(args: string): boolean {
  let input: { path?: unknown; paths?: unknown } | null;
  try {
    input = JSON.parse(args);
  } catch {
    return false;
  }
  let paths = input?.path ?? input?.paths;
  if (typeof paths === "string" && paths.trimStart().startsWith("[")) {
    try { paths = JSON.parse(paths); } catch { /* Keep the literal path. */ }
  }
  const entries = Array.isArray(paths) ? paths : [paths];
  return entries.some(path => typeof path === "string" &&
    path.split(/[;,\s]+/u).some(entry => isRemoteSshPath(entry.replace(/^"/u, ""))));
}

export function classifyLocalTool(
  tool: ToolCard,
  context: { providerSafety?: boolean } = {},
): LocalToolRiskResult {
  if (context.providerSafety)
    return { ...result("sensitive", false, "provider safety warning"), reasonCode: "provider-safety" };

  // These tools create background work rather than directly mutating a local
  // file, so they never gain a remembered grant of their own. Subagent dispatch
  // instead follows the parent's execution scope (see hasToolApproval), because
  // the child's own tool calls return to the same session for approval;
  // scheduled creation still asks outside Full access. Critical operations
  // remain on the explicit approval path.
  if (tool.name === "manage_scheduled_tasks" && isScheduledTaskList(tool.args))
    return result("read-only", false);
  if (["task", "create_scheduled_task", "manage_scheduled_tasks"].includes(tool.name))
    return result("sensitive", false, "background task dispatch");

  if (tool.name === "commit")
    return result("sensitive", false, "local Git history change");

  if (["read", "ls", "find", "grep", "glob"].includes(tool.name) && hasRemoteSshReadPath(tool.args))
    return { risk: "sensitive", rememberable: false, reasonCode: "network", reason: "remote SSH path" };
  if (["read", "ls", "find", "grep"].includes(tool.name))
    return result("read-only", false);

  // The single Cua `computer` tool mixes discovery and input. Classify by the
  // exact normalized action so a directory read is never reported as a desktop
  // mutation and an `act` is never treated as a safe read. A native `computer`
  // call uses the old chain shape and keeps its previous classification.
  if (tool.name === "computer") {
    try {
      const parsed = cuaComputerParamsSchema.safeParse(JSON.parse(tool.args));
      if (parsed.success)
        return cuaActionMutates(parsed.data.action)
          ? result("sensitive", false, "desktop input")
          : result("read-only", false, "desktop observation");
    } catch {
      // Unparseable arguments keep the conservative unrecognized-tool result.
    }
  }

  // Image gen is wrapped as write → xd://generate_image; it does not mutate the
  // workspace. Auto-approve for now so Chat/Work are not blocked on every draw.
  if (isGenerateImageToolCard(tool))
    return result("read-only", false, "generate_image");

  if (tool.name === "write" || tool.name === "edit") {
    if (ompMutationDeletes(tool.name, tool.args))
      return result("critical", false, "file deletion through edit");
    const paths = tool.mutationPaths ?? ompMutationPaths(tool.name, tool.args);
    return paths.length > 0
      ? result("ordinary-mutation", true, "workspace mutation")
      : result("sensitive", false, "mutation target could not be verified");
  }

  if (tool.name === "bash") {
    const command = parseBashArgs(tool.args);
    return command
      ? bashRisk(command)
      : result("unclassified", false, "bash arguments could not be parsed");
  }

  if (tool.name === "eval") {
    try {
      evalArgsSchema.parse(JSON.parse(tool.args));
      return { risk: "unclassified", rememberable: false, reasonCode: "inline-code",
        reason: "Eval requires a verified execution boundary" };
    } catch {
      return result("unclassified", false, "eval arguments could not be verified");
    }
  }

  return result("critical", false, "unrecognized local tool");
}
