import { useEffect, useId, useRef, useState } from "react";
import { Button, ListBox, Popover } from "@heroui/react";
import { CubeIcon } from "../ui/CubeIcon";
import type {
  UiRequestView as UiRequest,
  ToolCardView as ToolCard,
} from "../../shared/agent";
import { summarizeToolArgs } from "../../shared/agent";
import { formatPatchSummary } from "../../shared/tool-patch";
import { useTranslation } from "react-i18next";
import { btn, btnPrimary } from "../ui";
import { isInlineToolApproval } from "../ui-requests/PendingRequest";
import { splitApprovalChoices, type ApprovalChoice } from "./approval-bar";
import {
  approvalCardReason,
  explainToolApproval,
  type ToolApprovalExplanation,
} from "./tool-explain";

/** Prefer the input attached to the pending request over a later tool snapshot. */
function approvalArgs(tool: ToolCard | undefined, request: UiRequest): string {
  return request.toolArgs || tool?.args || "";
}

function barSummary(tool: ToolCard | undefined, request: UiRequest): string {
  const args = approvalArgs(tool, request) || request.message.trim();
  if (tool?.patch) return formatPatchSummary(tool.patch);
  return summarizeToolArgs(args);
}

function approvalPreview(
  toolName: string,
  text: string,
  summary: string,
  cwdLabel: string,
): string {
  if (
    toolName === "bash" ||
    toolName === "powershell" ||
    toolName === "eval" ||
    toolName === "run_scoped_command"
  ) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (
        toolName === "eval" &&
        parsed &&
        typeof parsed === "object" &&
        "code" in parsed &&
        typeof parsed.code === "string"
      )
        return parsed.code;
      if (
        parsed &&
        typeof parsed === "object" &&
        "command" in parsed &&
        typeof parsed.command === "string"
      ) {
        return toolName === "run_scoped_command" &&
          "cwd" in parsed &&
          typeof parsed.cwd === "string"
          ? `${cwdLabel}: ${parsed.cwd}\n${parsed.command}`
          : parsed.command;
      }
    } catch {
      // Keep the raw input visible when the tool arguments are not JSON.
    }
  }
  return summary || text;
}

function ApprovalInput({ text }: { text: string }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(true);
  const inputId = useId();
  return (
    <div className="approval-bar-input-section">
      <button
        type="button"
        className="approval-bar-input-toggle"
        aria-expanded={expanded}
        aria-controls={inputId}
        onClick={() => setExpanded((value) => !value)}
      >
        <CubeIcon
          name="chevron-down"
          size={13}
          aria-hidden="true"
          className={expanded ? "" : "-rotate-90"}
        />
        {t(expanded ? "approval.bar.hideInput" : "approval.bar.showInput")}
      </button>
      <pre
        id={inputId}
        className="approval-bar-input"
        hidden={!expanded}
        tabIndex={0}
        role="region"
        aria-label={t("approval.bar.input")}
      >
        {text}
      </pre>
    </div>
  );
}

const denyClass = `${btn} enabled:hover:border-danger/20 enabled:hover:bg-danger-soft enabled:hover:text-danger enabled:active:border-danger/30 enabled:active:bg-danger-soft enabled:active:text-danger`;

function scopeLabelKey(id: string): string | null {
  if (id === "allow-once") return "approval.bar.onceLabel";
  if (id === "allow-session") return "approval.bar.sessionLabel";
  if (id === "allow-workspace") return "approval.bar.workspaceLabel";
  return null;
}

function scopeDescriptionKey(id: string): string | null {
  if (id === "allow-once") return "approval.bar.onceDescription";
  if (id === "allow-session") return "approval.bar.sessionDescription";
  if (id === "allow-workspace") return "approval.bar.workspaceDescription";
  return null;
}

function ApprovalChoicesPopover({
  choices,
  onSelect,
  unavailableReason,
  disabled,
}: {
  choices: ApprovalChoice[];
  onSelect: (choice: ApprovalChoice, trigger: HTMLButtonElement | null) => void;
  unavailableReason: string;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  return (
    <div className="approval-scope">
      <Popover isOpen={open && !disabled} onOpenChange={setOpen}>
        <Button
          ref={triggerRef}
          variant="ghost"
          className="approval-scope-trigger"
          aria-label={t("approval.bar.scope")}
          aria-haspopup="dialog"
          aria-expanded={open}
          data-open={open || undefined}
          data-testid="approval-scope-trigger"
          isDisabled={disabled}
        >
          <CubeIcon name="chevron-down" size={13} aria-hidden="true" />
        </Button>
        <Popover.Content
          placement="top end"
          offset={8}
          className="approval-scope-popover"
          data-testid="approval-scope-popover"
        >
          <Popover.Dialog aria-label={t("approval.bar.scope")}>
            <div className="approval-scope-heading">
              {t("approval.bar.scope")}
            </div>
            <ListBox
              aria-label={t("approval.bar.scope")}
              className="approval-scope-list"
              onAction={(key) => {
                const choice = choices.find((item) => item.id === String(key));
                if (!choice || choice.disabled || disabled) return;
                setOpen(false);
                onSelect(choice, triggerRef.current);
              }}
            >
              {choices.map((choice) => {
                const evalSession =
                  choice.labelKey === "approval.allowEvalSession";
                const files =
                  choice.labelKey === "approval.allowFileSession" ||
                  choice.labelKey === "approval.allowFileWorkspace";
                const labelKey =
                  evalSession || files
                    ? choice.labelKey
                    : scopeLabelKey(choice.id);
                const descriptionKey = evalSession
                  ? "approval.evalSessionScope"
                  : files
                    ? "approval.fileScope"
                    : scopeDescriptionKey(choice.id);
                return (
                  <ListBox.Item
                    key={choice.id}
                    id={choice.id}
                    isDisabled={choice.disabled}
                    textValue={
                      labelKey
                        ? t(labelKey)
                        : choice.labelKey
                          ? t(choice.labelKey)
                          : choice.label
                    }
                    data-testid={`approval-scope-option-${choice.id}`}
                  >
                    <span className="approval-scope-option">
                      <span className="approval-scope-option-copy">
                        <span className="approval-scope-option-label">
                          {labelKey
                            ? t(labelKey)
                            : choice.labelKey
                              ? t(choice.labelKey)
                              : choice.label}
                        </span>
                        <span className="approval-scope-option-description">
                          {choice.disabled
                            ? unavailableReason
                            : (choice.description ??
                              (descriptionKey ? t(descriptionKey) : ""))}
                        </span>
                      </span>
                    </span>
                  </ListBox.Item>
                );
              })}
            </ListBox>
          </Popover.Dialog>
        </Popover.Content>
      </Popover>
    </div>
  );
}

/** 输入框上方的当前会话工具授权条。
 * 可记忆的工具审批用批准箭头打开选择菜单；选择任一范围后直接提交该授权。 */
export function ApprovalBar({
  requests,
  tools,
  onRespond,
}: {
  requests: readonly UiRequest[];
  tools: readonly ToolCard[];
  onRespond: (
    id: string,
    generation: number,
    value: string | boolean | null,
  ) => void | Promise<void>;
}) {
  const { t } = useTranslation();
  const inFlight = useRef(new Set<string>());
  const [response, setResponse] = useState<{
    key: string;
    pending: boolean;
    error?: string;
  } | null>(null);
  const pending = requests.filter(isInlineToolApproval);
  const request = pending[0];
  if (!request) return null;
  const requestKey = `${request.id}:${request.generation}`;
  const resolving = response?.key === requestKey && response.pending;
  const submit = async (value: string | boolean | null) => {
    if (inFlight.current.has(requestKey)) return;
    inFlight.current.add(requestKey);
    setResponse({ key: requestKey, pending: true });
    try {
      await onRespond(request.id, request.generation, value);
    } catch (error) {
      setResponse((current) =>
        current?.key === requestKey
          ? {
              key: requestKey,
              pending: false,
              error:
                error instanceof Error
                  ? error.message
                  : t("approval.bar.responseFailed"),
            }
          : current,
      );
    } finally {
      inFlight.current.delete(requestKey);
      setResponse((current) =>
        current?.key === requestKey ? { ...current, pending: false } : current,
      );
    }
  };

  const tool = tools.find((item) => item.id === request.toolCallId);
  const summary = barSummary(tool, request);
  const toolName = request.toolName ?? tool?.name ?? request.toolCallId ?? "";
  const source = request.workerContext
    ? t("approval.bar.workerAgent", {
        worker: request.workerContext.workerId ?? t("workers.unknown"),
        title: request.workerContext.title,
      })
    : "";
  const input =
    approvalArgs(tool, request) ||
    (request.i18n?.message
      ? t(request.i18n.message.key, request.i18n.message.params)
      : request.message);
  // The first-time Computer Use consent card keeps its dedicated copy; other
  // recognized CUA tools get parameter-aware naming and plain-language bullets.
  const firstTimeComputer =
    request.choices?.some((choice) => choice.id === "allow-computer") ?? false;
  const explanation: ToolApprovalExplanation | null = firstTimeComputer
    ? null
    : explainToolApproval(toolName, approvalArgs(tool, request));
  const title = explanation
    ? t("toolExplain.allowAction", { action: t(explanation.actionKey) })
    : (request.i18n?.title
        ? t(request.i18n.title.key, request.i18n.title.params)
        : request.title) || t("approval.bar.title");
  const preview = approvalPreview(
    toolName,
    approvalArgs(tool, request),
    summary,
    t("toolApproval.scopedCommandCwd"),
  );
  const { primary, scopes, menuChoices, deny } = splitApprovalChoices(request);
  const hasScopeChoices = menuChoices.some((choice) => !choice.disabled);
  const { reason, reasonDetail } = approvalCardReason(
    request,
    toolName,
    primary,
    scopes,
    t,
  );

  return (
    <ApprovalCard
      key={`${request.id}:${request.generation}`}
      request={request}
      toolName={toolName}
      title={title}
      preview={preview}
      input={input}
      source={source}
      reason={reason}
      reasonDetail={reasonDetail}
      workspacePath={request.approvalPolicy?.workspacePath}
      resolving={resolving}
      primary={primary}
      menuChoices={menuChoices}
      hasScopeChoices={hasScopeChoices}
      deny={deny}
      explanation={explanation}
      onSubmit={submit}
      remainingCount={pending.length - 1}
      error={response?.key === requestKey ? response.error : undefined}
    />
  );
}

function ApprovalCard({
  request,
  toolName,
  title,
  preview,
  input,
  source,
  reason,
  reasonDetail,
  workspacePath,
  resolving,
  primary,
  menuChoices,
  hasScopeChoices,
  deny,
  explanation,
  onSubmit,
  remainingCount,
  error,
}: {
  request: UiRequest;
  toolName: string;
  title: string;
  preview: string;
  input: string;
  source: string;
  reason: string;
  reasonDetail: string;
  workspacePath?: string;
  resolving: boolean;
  primary?: ApprovalChoice;
  menuChoices: ApprovalChoice[];
  hasScopeChoices: boolean;
  deny?: ApprovalChoice;
  explanation: ToolApprovalExplanation | null;
  onSubmit: (value: string | boolean | null) => void | Promise<void>;
  remainingCount: number;
  error?: string;
}) {
  const { t } = useTranslation();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsId = useId();
  const cardRef = useRef<HTMLDivElement>(null);
  const retryFocus = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!error) return;
    const card = cardRef.current;
    const target = retryFocus.current;
    const active = card?.ownerDocument.activeElement;
    // Disabled submission controls can leave focus on body. Only recover focus
    // still owned by this card; never interrupt navigation elsewhere.
    if (
      card &&
      target?.isConnected &&
      !target.disabled &&
      (active === card.ownerDocument.body || card.contains(active ?? null))
    ) {
      target.focus({ preventScroll: true });
    }
  }, [error]);
  const effect = request.i18n?.message
    ? t(request.i18n.message.key, request.i18n.message.params)
    : request.message;

  const primaryScope = primary && !primary.disabled ? scopeLabelKey(primary.id) : null;

  return (
    <div ref={cardRef} className="approval-bar-wrap">
      <div className="approval-bar" data-testid="approval-bar">
        <div className="approval-bar-tool-row">
          <CubeIcon
            name={toolName.startsWith("mcp__") ? "server" : "terminal"}
            size={16}
            aria-hidden="true"
            className="approval-bar-tool-icon"
          />
          <span className="approval-bar-tool" title={toolName}>
            {toolName}
          </span>
          {source && (
            <span className="approval-bar-context" title={source}>
              {source}
            </span>
          )}
        </div>
        <div className="approval-bar-title">{title}</div>
        {preview && (
          <pre className="approval-bar-preview" title={preview}>
            {preview}
          </pre>
        )}
        {explanation && explanation.bullets.length > 0 && (
          <ul className="approval-bar-bullets">
            {explanation.bullets.map((bullet, index) => (
              <li key={`${bullet.key}:${index}`}>
                {t(bullet.key, bullet.params)}
              </li>
            ))}
          </ul>
        )}
        {reason && (
          <p className="approval-bar-reason" data-testid="approval-reason">
            {reason}
          </p>
        )}
        {(workspacePath || primaryScope) && (
          <div className="mt-2" data-testid="approval-visible-scope">
            {workspacePath && (
              <ApprovalDetail
                label={t("approval.bar.workingDirectory")}
                value={workspacePath}
              />
            )}
            {primaryScope && (
              <ApprovalDetail
                label={t("approval.bar.scope")}
                value={t(primaryScope)}
              />
            )}
          </div>
        )}
        <div
          id={detailsId}
          className="approval-bar-details"
          hidden={!detailsOpen}
        >
          {reasonDetail && (
            <ApprovalDetail
              label={t("approval.bar.reviewDetail")}
              value={reasonDetail}
            />
          )}
          {effect && (
            <ApprovalDetail
              label={t("approval.bar.effectLabel")}
              value={effect}
            />
          )}
          {input && (
            <ApprovalInput
              key={`${request.id}:${request.generation}`}
              text={input}
            />
          )}
        </div>
        <div className="approval-bar-actions-row">
          <button
            type="button"
            className="approval-bar-details-toggle"
            aria-expanded={detailsOpen}
            aria-controls={detailsId}
            onClick={() => setDetailsOpen((value) => !value)}
          >
            <CubeIcon
              name="chevron-down"
              size={14}
              aria-hidden="true"
              className={detailsOpen ? "approval-bar-details-chevron-open" : ""}
            />
            {t(
              detailsOpen
                ? "approval.bar.hideDetails"
                : "approval.bar.showDetails",
            )}
          </button>
          <div className="approval-bar-actions">
            {hasScopeChoices && (
              <div className="approval-bar-approve-group">
                {primary && (
                  <button
                    type="button"
                    className={`${btnPrimary} pl-12 pr-12 approval-bar-action approval-bar-approve-main enabled:cursor-pointer disabled:cursor-not-allowed!`}
                    data-testid="approval-allow-once"
                    disabled={resolving}
                    onClick={(event) => {
                      retryFocus.current = event.currentTarget;
                      void onSubmit(primary.id);
                    }}
                  >
                    {primary.labelKey ? t(primary.labelKey) : primary.label}
                  </button>
                )}
                <ApprovalChoicesPopover
                  key={request.id}
                  choices={menuChoices}
                  unavailableReason={reason}
                  disabled={resolving}
                  onSelect={(choice, trigger) => {
                    retryFocus.current = trigger;
                    void onSubmit(choice.id);
                  }}
                />
              </div>
            )}
            {!hasScopeChoices && primary && (
              <button
                type="button"
                className={`${btnPrimary} approval-bar-action enabled:cursor-pointer disabled:cursor-not-allowed!`}
                data-testid="approval-allow-once"
                disabled={resolving}
                onClick={(event) => {
                  retryFocus.current = event.currentTarget;
                  void onSubmit(primary.id);
                }}
              >
                {primary.labelKey ? t(primary.labelKey) : primary.label}
              </button>
            )}
            {deny && (
              <button
                type="button"
                className={`${denyClass} approval-bar-action approval-bar-deny enabled:cursor-pointer disabled:cursor-not-allowed!`}
                disabled={resolving}
                onClick={(event) => {
                  retryFocus.current = event.currentTarget;
                  void onSubmit(deny.id);
                }}
              >
                {deny.labelKey ? t(deny.labelKey) : deny.label}
              </button>
            )}
            {remainingCount > 0 && (
              <span className="approval-bar-remaining">
                {t("approval.bar.remaining", { count: remainingCount })}
              </span>
            )}
          </div>
        </div>
        {error && (
          <p role="alert" className="approval-bar-error">
            {error}
          </p>
        )}
      </div>
      <p className="approval-bar-footnote">{t("approval.bar.footnote")}</p>
    </div>
  );
}

function ApprovalDetail({ label, value }: { label: string; value: string }) {
  return (
    <div className="approval-bar-detail-row">
      <span className="approval-bar-detail-label">{label}</span>
      <span className="approval-bar-detail-value">{value}</span>
    </div>
  );
}
