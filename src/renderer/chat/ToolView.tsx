import { ToolWebsiteSources } from "./ToolWebsiteSources";
import { JsonBlock } from "./ToolDataDisclosure";
import { Disclosure } from "@heroui/react";
import { WorkToolOutput } from "./WorkToolOutput";
import { compactProcessPath } from "./process-tool-groups";
import { deliveryObjectSummary } from "./tool-delivery-summary";
import { CodeBlock, toolOutputLanguage } from "./CodeBlock";
import { workDuration, workRequestStatus } from "./work-status-copy";
import { SearchResultDetails } from "./SearchResultDetails";
import { searchResultFiles } from "./tool-search-details";
import { Fragment, memo, useContext, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { CircleAlert } from "lucide-react";
import { CubeIcon } from "../ui/CubeIcon";
import {
  ConversationActivity,
  ConversationActivityFocus,
} from "./conversation-activity";
import {
  summarizeToolArgs,
  type ToolCardView as ToolCard,
  type UiRequestView as UiRequest,
} from "../../shared/agent";
import { formatPatchSummary } from "../../shared/tool-patch";
import { formatElapsed } from "./tool-groups";
import {
  toolOutputPreview,
  toolResultChips,
  type ToolResultChip,
} from "./tool-row-presentation";
import { useElapsedSince } from "./useElapsed";
import { PatchDiff } from "../review/PatchDiff";
import { TranscriptReadingModel } from "./models/transcript-reading";
import { useTranscriptDisclosure } from "./use-transcript-disclosure";

function extractRawJsonStringField(rawJson: string, key: string): string | null {
  // OMP wraps mid-stream truncated tool arguments in { __parseError, __rawJson }.
  // Recover only already-closed string fields; never expose internal sentinel keys.
  const match = new RegExp(`(?:^|[{,])\\s*"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(
    rawJson.slice(0, 4096),
  );
  if (!match) return null;
  try {
    const value: unknown = JSON.parse(`"${match[1]}"`);
    return typeof value === "string" && value.trim() ? value : null;
  } catch {
    return null;
  }
}

function readToolStringField(
  input: Record<string, unknown>,
  key: string,
): string | null {
  const value = input[key];
  if (typeof value === "string" && value.trim()) return value;
  if (typeof input.__rawJson === "string")
    return extractRawJsonStringField(input.__rawJson, key);
  return null;
}

function summarizeRunArgs(args: string): string {
  try {
    const parsed: unknown = JSON.parse(args);
    if (
      parsed !== null &&
      typeof parsed === "object" &&
      !Array.isArray(parsed)
    ) {
      const input = parsed as Record<string, unknown>;
      const command = readToolStringField(input, "command");
      const cwd = readToolStringField(input, "cwd");
      const summary = [
        command ? `command: ${command}` : null,
        cwd ? `cwd: ${cwd}` : null,
      ]
        .filter((value): value is string => value !== null)
        .join(" · ");
      if (summary) return summary.replace(/\s+/g, " ");
    }
  } catch {
    // Non-JSON input keeps the shared compact summary.
  }
  return summarizeToolArgs(args);
}

type ToolAction =
  | "read"
  | "list"
  | "search"
  | "write"
  | "edit"
  | "run"
  | "fetch"
  | "fork"
  | "delegate"
  | "todo"
  | "wait"
  | "deliver"
  | "use";

export function toolAction(name: string): ToolAction {
  if (name === "wait") return "wait";
  if (name === "deliver_resources") return "deliver";
  const normalized = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  const matches = (...aliases: string[]) =>
    aliases.some((alias) => normalized === alias || normalized.endsWith(alias));
  if (matches("websearch", "searchquery", "fetch", "http", "browser"))
    return "fetch";
  if (matches("read", "readfile", "fileread")) return "read";
  if (matches("glob", "list", "listfiles", "findfiles")) return "list";
  if (matches("grep", "rg", "search", "searchfiles")) return "search";
  if (matches("write", "writefile", "createfile")) return "write";
  if (matches("edit", "editfile", "applypatch", "patch")) return "edit";
  if (matches("fork", "forkagent", "forktask", "forksession")) return "fork";
  if (matches("task", "subagent")) return "delegate";
  if (normalized === "todowrite") return "todo";
  if (matches("bash", "shell", "exec", "execcommand", "runcommand", "terminal"))
    return "run";
  return "use";
}

export function ToolActionIcon({
  action,
  name,
}: {
  action: ToolAction;
  name: string;
}) {
  const props = { size: 14, "aria-hidden": true as const };
  switch (action) {
    case "read":
      return <CubeIcon name="document" {...props} />;
    case "list":
      return <CubeIcon name="folder" {...props} />;
    case "search":
      return <CubeIcon name="magnifier" {...props} />;
    case "write":
    case "edit":
      return <CubeIcon name="pencil" {...props} />;
    case "run":
      return <CubeIcon name="terminal" {...props} />;
    case "fetch":
      return <CubeIcon name="earth" {...props} />;
    case "fork":
      return <CubeIcon name="code-fork" {...props} />;
    case "delegate":
      return <CubeIcon name="face-robot" {...props} />;
    case "todo":
      return <CubeIcon name="list-check" {...props} />;
    default:
      return (
        <CubeIcon
          name={
            name.startsWith("mcp__")
              ? "server"
              : name === "eval"
                ? "terminal"
                : "wrench"
          }
          {...props}
        />
      );
  }
}

const SUMMARY_KEYS: Record<ToolAction, readonly string[]> = {
  read: ["path", "file_path", "filePath"],
  list: ["path", "pattern", "glob"],
  search: ["query", "pattern", "path"],
  write: ["path", "file_path", "filePath"],
  edit: ["path", "file_path", "filePath"],
  run: ["command", "cmd"],
  fetch: ["url", "query"],
  fork: ["prompt", "task", "description", "name"],
  delegate: ["description", "agent"],
  todo: [],
  wait: [],
  deliver: ["paths"],
  use: [
    "command",
    "cmd",
    "path",
    "file_path",
    "filePath",
    "url",
    "query",
    "pattern",
    "prompt",
  ],
};

function summarizeToolInput(action: ToolAction, args: string): string {
  if (action === "run") return summarizeRunArgs(args);
  try {
    const parsed: unknown = JSON.parse(args);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const input = parsed as Record<string, unknown>;
      for (const key of SUMMARY_KEYS[action]) {
        const value = readToolStringField(input, key);
        if (value) return value.replace(/\s+/g, " ").trim();
      }
    }
  } catch {
    // Non-JSON input keeps the shared compact summary.
  }
  return summarizeToolArgs(args);
}

/** Tool status labels live in the dictionary (tool.status.*). */

function approvalAddsDetail(
  message: string,
  args: string,
  summary: string,
): boolean {
  const text = message.trim();
  if (!text) return false;
  const haystack = `${summary}\n${args}`;
  return !haystack.includes(text);
}

function chipLabel(
  chip: ToolResultChip,
  t: (key: string, options?: { count: number }) => string,
): string {
  return chip.kind === "truncated"
    ? t("tool.chip.truncated")
    : t(`tool.chip.${chip.kind}`, { count: chip.count });
}

function ToolResultBadges({ chips }: { chips: readonly ToolResultChip[] }) {
  const { t } = useTranslation();
  if (chips.length === 0) return null;
  return (
    <span className="flex shrink-0 items-center gap-1">
      {chips.map((chip) => (
        <span
          key={chip.kind}
          className="rounded-full bg-surface px-1.5 py-px text-[11px] font-normal text-muted ring-1 ring-border"
        >
          {chipLabel(chip, t)}
        </span>
      ))}
    </span>
  );
}


export const ToolView = memo(function ToolView({
  tool,
  approval,
  disclosure,
  displayName,
}: {
  tool: ToolCard;
  approval?: UiRequest;
  disclosure?: { model: TranscriptReadingModel; owner: string; key: string };
  displayName?: string;
}) {
  const { t } = useTranslation();
  const detailsId = useId();
  const activityEnabled = useContext(ConversationActivity);
  const focus = useContext(ConversationActivityFocus);
  const compact = focus !== undefined;
  const focused = !compact || (focus?.kind === "tool" && focus.id === tool.id);
  const patch = tool.patch;
  const action = toolAction(tool.name);
  const summary = tool.computerUse?.title
    ? tool.computerUse.title
    : patch
      ? formatPatchSummary(patch)
      : tool.name === "deliver_resources"
        ? deliveryObjectSummary(tool.args)
        : (tool.summary ?? summarizeToolInput(action, tool.args));
  const [localReading] = useState(() => new TranscriptReadingModel());
  const reading = disclosure ?? {
    model: localReading,
    owner: "tool-view",
    key: tool.id,
  };
  const details = useTranscriptDisclosure(
    reading.model,
    reading.owner,
    `tool:${reading.key}`,
    !compact,
  );
  // 运行中本地秒级计时：部分工具（如静默的 bash）长时间不产生
  // tool_execution_update，事件带来的 elapsedMs 会停在 0 ms；这里用
  // startedAt 本地跳动，结束时回落到事件带来的耗时。
  const liveElapsed = useElapsedSince(
    tool.startedAt,
    tool.status === "running" && activityEnabled,
  );
  const isRun = displayName === "bash";
  const statusVisible =
    (!compact && (isRun || tool.status === "running")) ||
    tool.status === "error" ||
    tool.status === "pending" ||
    tool.status === "unknown";
  const actionLabel =
    isRun && tool.status !== "running"
      ? "bash"
      : action === "use"
        ? (displayName ?? tool.name)
        : t(
            `tool.action.${action}.${tool.status === "running" ? "running" : "done"}`,
          );
  const statusLabel =
    tool.status === "error" &&
    tool.output.trim().startsWith("Tool call denied by user:")
      ? t(compact ? "workStatus.denied" : "tool.status.denied")
      : tool.status === "running"
        ? `${t(compact ? "workStatus.working" : "tool.status.running")}${liveElapsed != null ? ` · ${compact ? workDuration(liveElapsed, t) : formatElapsed(liveElapsed)}` : ""}`
        : isRun && tool.status === "done"
          ? `${t(compact ? "workStatus.completed" : "tool.status.done")}${tool.elapsedMs > 0 ? ` · ${tool.elapsedMs} ms` : ""}`
          : compact && tool.status === "pending"
            ? t(workRequestStatus(approval ? [approval] : [], true))
            : compact && tool.status === "unknown"
              ? t("workStatus.unconfirmed")
              : compact && tool.status === "done"
                ? t("workStatus.completed")
                : t(`tool.status.${tool.status}`);
  const detailStatusLabel =
    tool.status === "done" && !isRun && tool.elapsedMs > 0
      ? `${statusLabel} · ${compact ? workDuration(tool.elapsedMs, t) : formatElapsed(tool.elapsedMs)}`
      : statusLabel;
  const chips = toolResultChips(action, tool.output, patch?.truncated === true);
  const chipText = chips.map((chip) => chipLabel(chip, t)).join(" · ");
  const outputPreview = toolOutputPreview(tool.output);
  const searchFiles =
    (compact ? details.present : details.open) && tool.status === "done" && !patch
      ? searchResultFiles(tool.name, tool.output)
      : null;
  const Root = compact ? Disclosure.Root : "details";
  const Trigger = compact ? Disclosure.Trigger : "summary";
  const Content = compact ? Disclosure.Content : "div";
  const Header = compact ? "div" : Fragment;
  return (
    <Root
      className={`conversation-tool group/tool w-full min-w-0 ${compact ? "work-disclosure" : ""}`}
      data-status={tool.status}
      {...(compact ? { isExpanded: details.open, onExpandedChange: details.toggle } : { open: details.open })}
      {...details.bodyEvents}
    >
      <Header {...(compact ? { className: "work-disclosure-header" } : {})}>
      <Trigger
        ref={details.titleRef as React.Ref<HTMLButtonElement>}
        data-transcript-key={details.titleKey}
        onClick={compact ? undefined : (event) => {
          event.preventDefault();
          details.toggle();
        }}
        aria-expanded={details.open}
        aria-controls={detailsId}
        aria-label={`${actionLabel}${summary ? ` · ${summary}` : ""}${chipText ? ` · ${chipText}` : ""}${statusVisible || tool.status === "done" ? ` · ${statusLabel}` : ""}`}
        className="work-disclosure-trigger conversation-tool-trigger flex min-w-0 cursor-pointer list-none items-center text-left font-medium outline-none select-none [&::-webkit-details-marker]:hidden [&::marker]:hidden"
      >
        <span className="flex shrink-0 items-center text-muted">
          <ToolActionIcon action={action} name={tool.name} />
        </span>
        <span
          className={`conversation-tool-name shrink-0 font-medium ${tool.status === "running" && activityEnabled && !approval && focused ? "work-current-action" : ""}`}
        >
          {actionLabel}
        </span>
        {summary ? (
          <span
            className={`conversation-tool-summary min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap font-normal text-muted ${isRun ? "font-mono text-[12px]" : "text-[12.5px]"}`}
          >
            {compact && ["read", "write", "edit", "list"].includes(action) ? compactProcessPath(summary) : summary}
          </span>
        ) : (
          <span className="conversation-tool-summary min-w-0 flex-1" />
        )}
        {tool.status === "done" && <ToolWebsiteSources name={tool.name} output={tool.output} />}
        <ToolResultBadges chips={chips} />
        {statusVisible ? (
          <span className="conversation-tool-status flex shrink-0 items-center gap-1.5 pl-1 text-[11.5px] font-normal text-muted">
            {tool.status === "error" ? (
              <CircleAlert
                size={13}
                className="text-danger"
                aria-hidden="true"
              />
            ) : isRun && tool.status !== "running" ? (
              <span
                className={`h-1.5 w-1.5 rounded-full ${tool.status === "done" ? "bg-[var(--success)]" : "bg-muted"}`}
                aria-hidden="true"
              />
            ) : null}
            <span>{statusLabel}</span>
          </span>
        ) : null}
        <CubeIcon
          name="chevron-right"
          size={13}
          className={`conversation-tool-caret ml-1 shrink-0 text-muted transition-transform duration-150 ${details.open ? "rotate-90" : ""}`}
          aria-hidden="true"
        />
      </Trigger>
      </Header>
      <Content
        id={detailsId}
        className={`conversation-tool-content transcript-disclosure-body text-muted${compact ? " work-tool-details" : ""}`}
        {...(compact ? { role: "region", "aria-label": `${actionLabel}${summary ? ` · ${summary}` : ""}` } : {})}
        hidden={!compact && !details.open}
        inert={!details.open}
      >
        {(compact ? details.present : details.open) ? (
          <>
            {(action === "wait" || action === "deliver") && <p className="conversation-tool-metadata"><code>{tool.name}</code></p>}
            {compact && tool.status !== "done" && (
              <p
                className="conversation-tool-metadata"
                data-testid="tool-detail-status"
              >
                {detailStatusLabel}
              </p>
            )}
            {approval &&
              approvalAddsDetail(approval.message, tool.args, summary) && (
                <p className="mb-0 mt-2 text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere text-muted">
                  {approval.message}
                </p>
              )}
            {approval?.approvalPolicy?.reasonCode &&
              approval.approvalPolicy.reasonCode !== "outside-workspace" && (
                <p className="mt-2 text-xs text-muted">
                  {approval.approvalPolicy.reasonCode === "auto-review"
                    ? (approval.approvalPolicy.reason ??
                      t("approval.reviewUnavailable"))
                    : t(
                        `approval.reasons.${approval.approvalPolicy.reasonCode}`,
                      )}
                </p>
              )}
            {patch ? <PatchDiff patch={patch} /> : null}
            {searchFiles ? <SearchResultDetails files={searchFiles} /> : null}
            {!patch && !searchFiles && outputPreview.preview ? (compact ?
              <WorkToolOutput output={tool.output} error={tool.status === "error"} /> : <CodeBlock
                code={outputPreview.preview}
                tone={compact && tool.status === "error" ? "error" : "neutral"}
                language={toolOutputLanguage(outputPreview.preview)}
                surface="tool"
                showHeader={false}
              />
            ) : null}
            {tool.output && (patch || searchFiles || (!compact && outputPreview.folded)) ? (
              <JsonBlock
                label={t("tool.detailOutputLabel")}
                error={compact && tool.status === "error"}
                text={tool.output}
                truncatedNote={t("tool.outputTruncated")}
              />
            ) : null}
            {!compact && (
              <JsonBlock
                label={t("tool.detailArgsLabel")}
                text={tool.args}
                truncatedNote={t("tool.argsTruncated")}
              />
            )}
          </>
        ) : null}
      </Content>
    </Root>
  );
});
