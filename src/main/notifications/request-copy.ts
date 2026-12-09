import type { UiRequest } from "../../shared/agent";
import { MAX_NOTICE_BODY } from "../../shared/notifications";
import { plainPreview } from "./policy";

type Language = "zh-CN" | "en-US";
export const isApprovalRequest = (request: UiRequest): boolean =>
  Boolean(request.toolCallId || request.approvalPolicy);

/** Interaction details are optional; never reuse full approval messages/args. */
export function safeDetail(value: string, limit = MAX_NOTICE_BODY): string {
  return plainPreview(
    value
      .slice(0, 16000)
      .replace(
        /\b(?:sk-[\w-]{12,}|gh[pousr]_[\w]{12,}|Bearer\s+\S+)/gi,
        "[REDACTED]",
      )
      .replace(
        /(?:api[_-]?key|token|secret|password)\s*[:=]\s*[^\s,;]+/gi,
        "[REDACTED]",
      )
      .replace(/https?:\/\/[^\s<>"'，。]+/gi, (value) => {
        try {
          return new URL(value).hostname;
        } catch {
          return "[URL]";
        }
      })
      .replace(/(?:\/[^\s，。]+|[A-Z]:\\[^\s，。]+)/g, "[PATH]"),
    limit,
  );
}

function commandLabel(command: unknown): string {
  if (typeof command !== "string") return "";
  // A prefix must not make a compound command look like a single operation.
  if (/[;&|><`$\r\n]/.test(command)) return "";
  const match = command.match(
    /^\s*(yarn|npm|pnpm|bun|git)\s+([a-z][a-z0-9:-]*)\b/,
  );
  if (!match) return "";
  const allowed: Record<string, readonly string[]> = {
    yarn: ["build", "test", "lint", "typecheck", "install"],
    npm: ["run", "test", "install", "ci"],
    pnpm: ["build", "test", "lint", "install", "run"],
    bun: ["run", "test", "install"],
    git: [
      "status",
      "diff",
      "log",
      "fetch",
      "pull",
      "push",
      "commit",
      "checkout",
      "switch",
    ],
  };
  return allowed[match[1]].includes(match[2]) ? `${match[1]} ${match[2]}` : "";
}

function approvalBody(request: UiRequest, language: Language): string {
  const zh = language === "zh-CN";
  let operation = "";
  if (request.url) {
    try {
      const url = new URL(request.url);
      if (["http:", "https:"].includes(url.protocol))
        operation = zh
          ? `请求访问 ${url.hostname}。`
          : `Access requested for ${url.hostname}.`;
    } catch {
      /* An invalid URL is not a displayable site. */
    }
  }
  const tool = request.toolName;
  if (
    !operation &&
    ["bash", "powershell", "write", "edit"].includes(tool ?? "")
  ) {
    let args: Record<string, unknown> = {};
    try {
      args = JSON.parse(request.toolArgs ?? "{}");
    } catch {
      /* Generic fallback. */
    }
    if (args && typeof args === "object" && !Array.isArray(args)) {
      if (tool === "bash" || tool === "powershell") {
        const command = commandLabel(args.command);
        operation = command
          ? zh
            ? `请求运行 ${command}。`
            : `Run requested: ${command}.`
          : zh
            ? "请求执行本地命令。"
            : "A local command requires approval.";
      } else {
        const path = args.path ?? args.file_path;
        const filename =
          typeof path === "string"
            ? safeDetail(path.split(/[\\/]/).at(-1) ?? "", 60)
            : "";
        operation = zh
          ? `请求${tool === "write" ? "写入" : "编辑"}文件${filename ? ` ${filename}` : ""}。`
          : `${tool === "write" ? "Write" : "Edit"} requested${filename ? `: ${filename}` : " for a file"}.`;
      }
    }
  }
  if (
    !operation &&
    request.approvalPolicy?.reasonCode === "computer-authorization"
  )
    operation = zh
      ? "请求查看屏幕并操作桌面应用。"
      : "Screen viewing and desktop control require approval.";
  if (!operation) return "";
  const reason = safeDetail(request.approvalPolicy?.reason ?? "", 80);
  return operation + (reason ? ` ${reason}` : "");
}

/** Format the same live anchor that the notification will open. */
export function requestNoticeBody(
  request: UiRequest,
  others: number,
  language: Language,
): string {
  if (["secret", "manual_code"].includes(request.kind)) return "";
  const zh = language === "zh-CN";
  const suffix = others
    ? zh
      ? ` 另有 ${others} 项待处理请求。`
      : ` ${others} other pending request(s).`
    : "";
  const budget = MAX_NOTICE_BODY - [...suffix].length;
  if (isApprovalRequest(request)) {
    const body = approvalBody(request, language);
    return body ? plainPreview(body, budget) + suffix : "";
  }
  const question =
    request.questions?.[request.askIndex ?? 0] ?? request.questions?.[0];
  const text = safeDetail(
    question?.question || request.message || request.title,
    160,
  );
  if (!text) return "";
  const options =
    question?.options.map((option) => option.label) ??
    request.choices?.map((choice) => choice.label) ??
    request.options;
  const extra =
    options.length > 3
      ? zh
        ? ` 另有 ${options.length - 3} 个选项。`
        : ` ${options.length - 3} more option(s).`
      : "";
  const labels = options
    .slice(0, 3)
    .map((label, index) => `${index + 1}. ${safeDetail(label, 24)}`)
    .join(" ");
  return (
    plainPreview(
      text + (labels ? ` ${labels}` : ""),
      budget - [...extra].length,
    ) +
    extra +
    suffix
  );
}
