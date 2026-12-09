import type { ToolCard, UiRequest } from "../../shared/agent.js";
import type { LocalToolRiskResult } from "../../shared/permissions.js";
import type { BosagentRuntimeEvent } from "../../transport/omp-event-projector.js";

type ApprovalEvent = Extract<
  BosagentRuntimeEvent,
  { type: "runtime.ui-request" }
>;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Eval JS/Python/shell bridges invoke session tools directly with synthetic
 * call IDs that never emit top-level tool_execution_start/end frames. */
export function isEvalBridgeToolCallId(toolCallId: string, toolName: string): boolean {
  const jsPrefix = `js-${toolName}-`;
  if (toolCallId.startsWith(jsPrefix) && UUID_PATTERN.test(toolCallId.slice(jsPrefix.length)))
    return true;
  const preludePrefix = `prelude-${toolName}-`;
  if (toolCallId.startsWith(preludePrefix) && UUID_PATTERN.test(toolCallId.slice(preludePrefix.length)))
    return true;
  return toolCallId.startsWith("sh-") && UUID_PATTERN.test(toolCallId.slice(3));
}

/** Synthetic approval cards that belong to an enclosing tool call (or an
 * internal eval bridge call) must be removed once the approval settles. */
export function isTransientApprovalTool(
  event: ApprovalEvent,
  synthetic: ToolCard | null,
): boolean {
  if (!synthetic) return false;
  return (
    event.approvalSource === "eval-prelude" ||
    ["computer", "scoped_file_write", "commit"].includes(synthetic.name) ||
    isEvalBridgeToolCallId(synthetic.id, synthetic.name)
  );
}

/** Resolve synthetic/pending tool cards after an approval response or cancel
 * and keep inFlightToolCallIds strictly aligned with running tools. */
export function applyApprovalToolResolution(
  tools: readonly ToolCard[],
  options: {
    toolIds: ReadonlySet<string>;
    transientIds: ReadonlySet<string>;
    approved: boolean;
    now?: number;
  },
): { tools: ToolCard[]; inFlightToolCallIds: string[] } {
  const now = options.now ?? Date.now();
  const nextTools = tools
    .filter((tool) => !options.transientIds.has(tool.id))
    .map((tool) =>
      options.toolIds.has(tool.id) && tool.status === "pending"
        ? {
            ...tool,
            status: options.approved ? ("running" as const) : ("error" as const),
            elapsedMs: options.approved
              ? tool.elapsedMs
              : Math.max(0, now - tool.startedAt),
          }
        : tool,
    );
  return {
    tools: nextTools,
    inFlightToolCallIds: nextTools
      .filter((tool) => tool.status === "running")
      .map((tool) => tool.id),
  };
}

/** OMP already evaluated its policy before asking. Keep that decision per
 * invocation, even if a standalone tool with the same name has a grant. */
export function evalPreludeApprovalRisk(event: BosagentRuntimeEvent): LocalToolRiskResult | undefined {
  if (event.type === "runtime.ui-request" && event.approvalSource === "eval-prelude" &&
      event.method === "select" && event.options?.join("|") === "Approve|Deny" &&
      event.toolName !== "computer")
    return { risk: "sensitive", rememberable: false, reasonCode: event.providerSafety ? "provider-safety" : "sensitive" };
}

/** Only scoped tools advertise reusable grants; eval never grants a workspace. */
export function toolApprovalChoices(toolName: string, rememberable: boolean): NonNullable<UiRequest["choices"]> {
  const choices: NonNullable<UiRequest["choices"]> = [
    { id: "allow-once", label: "允许本次", labelKey: "approval.allowOnce" },
  ];
  if (rememberable) {
    const files = toolName === "write" || toolName === "edit";
    choices.push(toolName === "eval" || toolName === "bash"
      ? { id: "allow-session", label: "本会话允许代码执行与文件修改", labelKey: "approval.allowEvalSession" }
      : files
        ? { id: "allow-session", label: "本会话允许修改文件", labelKey: "approval.allowFileSession" }
        : { id: "allow-session", label: "允许本会话", labelKey: "approval.allowSession" });
    if (toolName !== "eval") choices.push(files
      ? { id: "allow-workspace", label: "此工作区允许修改文件", labelKey: "approval.allowFileWorkspace" }
      : { id: "allow-workspace", label: "允许此工作区", labelKey: "approval.allowWorkspace" });
  }
  choices.push({ id: "deny", label: "拒绝", labelKey: "approval.deny" });
  return choices;
}

export function unverifiedNativeApprovalTool(
  event: Extract<BosagentRuntimeEvent, { type: "runtime.ui-request" }>,
): ToolCard | null {
  if (
    event.method !== "select" ||
    event.options?.join("|") !== "Approve|Deny" ||
    event.nativeSubagentId ||
    typeof event.toolCallId !== "string" ||
    event.toolCallId.length === 0 ||
    event.toolCallId.length > 200
  )
    return null;
  return {
    id: event.toolCallId,
    name: event.toolName?.slice(0, 200) || "tool",
    args: event.approvalArgs?.slice(0, 100_000) ?? "",
    output: "",
    status: "pending",
    startedAt: Date.now(),
    elapsedMs: 0,
  };
}

/** OMP may request approval before emitting tool_execution_start. When the
 * request carries a validated tool identity, the projection can use this
 * pending card for the same approval and scope flow as a running tool. */
export function nativeApprovalTool(event: ApprovalEvent): ToolCard | null {
  if (
    event.method !== "select" ||
    event.options?.join("|") !== "Approve|Deny" ||
    event.nativeSubagentId ||
    !event.toolCallId ||
    !event.toolName ||
    typeof event.providerSafety !== "boolean" ||
    !event.approvalArgs ||
    event.approvalArgs.length > 100_000
  )
    return null;
  try {
    const args: unknown = JSON.parse(event.approvalArgs);
    if (!args || typeof args !== "object" || Array.isArray(args)) return null;
  } catch {
    return null;
  }
  return {
    id: event.toolCallId,
    name: event.toolName,
    args: event.approvalArgs,
    output: "",
    status: "pending",
    startedAt: Date.now(),
    elapsedMs: 0,
  };
}

/** Use main's familiar tool descriptions and translation keys, with an explicit
 * explanation for shell commands. `sandboxedNetwork` marks a network-capable
 * command whose running process can only reach the sandbox's fixed ports; the
 * card states that limit instead of implying approval makes the call succeed. */
export function describeNativeApproval(
  tool: ToolCard,
  options: { sandboxedNetwork?: boolean; evalPrelude?: boolean } = {},
): Pick<UiRequest, "title" | "message" | "i18n"> {
  if (options.evalPrelude && tool.name !== "commit")
    return {
      title: `允许运行 ${tool.name}？`,
      message: "",
      i18n: { title: { key: "toolApproval.runOtherTitle", params: { tool: tool.name } } },
    };
  let input: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(tool.args);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      input = parsed as Record<string, unknown>;
  } catch {
    /* The native title remains available when arguments are malformed. */
  }
  const path = typeof input.path === "string" ? input.path : "";
  const command = typeof input.command === "string" ? input.command : "";
  if (tool.name === "scoped_file_write") {
    const bytes = typeof input.bytes === "number" ? input.bytes : 0;
    return { title: "允许写入工作区外文件？", message: `将创建或覆盖 ${path}（${bytes} 字节）。仅授权本次写入，系统权限仍然适用。`,
      i18n: { title: { key: "toolApproval.scopedFileTitle" }, message: { key: "toolApproval.scopedFileMessage", params: { path, bytes } } } };
  }
  if (tool.name === "run_scoped_command") {
    return { title: "允许在沙箱外执行此命令？", message: "",
      i18n: { title: { key: "toolApproval.scopedCommandTitle" }, message: { key: "toolApproval.scopedCommandMessage" } } };
  }
  if (tool.name === "commit")
    return {
      title: input.amend === true ? "允许修改上一条 Git 提交？" : "允许创建 Git 提交？",
      message: "",
      i18n: { title: { key: input.amend === true ? "toolApproval.gitAmendTitle" : "toolApproval.gitCommitTitle" } },
    };
  if (tool.name === "eval")
    return {
      title: "允许执行代码？",
      message: "将执行本地代码，可能读写文件或访问网络。网站访问和敏感业务操作仍需各自授权。",
      i18n: {
        title: { key: "toolApproval.evalTitle" },
        message: { key: "toolApproval.evalMessage" },
      },
    };
  if (tool.name === "write")
    return {
      title: "允许写入文件？",
      message: path ? `将创建或覆盖 ${path}` : "将写入工作目录中的文件。",
      i18n: {
        title: { key: "toolApproval.writeTitle" },
        message: path
          ? { key: "toolApproval.writeWithPath", params: { path } }
          : { key: "toolApproval.writeWithoutPath" },
      },
    };
  if (tool.name === "edit")
    return {
      title: "允许编辑文件？",
      message: path ? `将修改 ${path}` : "将修改工作目录中的文件。",
      i18n: {
        title: { key: "toolApproval.editTitle" },
        message: path
          ? { key: "toolApproval.editWithPath", params: { path } }
          : { key: "toolApproval.editWithoutPath" },
      },
    };
  if (tool.name === "bash" || tool.name === "powershell") {
    const sandboxedNetwork = options.sandboxedNetwork === true;
    return {
      title: "允许执行命令？",
      message: command
        ? sandboxedNetwork
          ? `Agent 请求在此电脑执行命令：${command}。当前沙箱只允许 80/443/22 端口的出站连接；其他端口需要单独授权的执行方式。`
          : `Agent 请求在此电脑执行命令：${command}`
        : "将在工作目录执行一条本地命令。",
      i18n: {
        title: { key: "toolApproval.bashTitle" },
        message: command
          ? sandboxedNetwork
            ? { key: "toolApproval.bashReviewSandboxedNetwork", params: { command } }
            : { key: "toolApproval.bashReviewCommand", params: { command } }
          : { key: "toolApproval.bashWithoutCommand" },
      },
    };
  }
  if (tool.name === "mcp" || tool.name.startsWith("mcp__"))
    return {
      title: "允许调用 MCP 工具？",
      message:
        "将通过已配置的 MCP 服务器执行操作。这可能访问外部服务或修改远程数据，不是本地沙箱。",
      i18n: {
        title: { key: "toolApproval.mcpTitle" },
        message: { key: "toolApproval.mcpMessage" },
      },
    };
  return {
    title: `允许运行 ${tool.name}？`,
    message: "此操作可能修改文件或执行本地代码。",
    i18n: {
      title: { key: "toolApproval.runOtherTitle", params: { tool: tool.name } },
      message: { key: "toolApproval.otherMessage" },
    },
  };
}
