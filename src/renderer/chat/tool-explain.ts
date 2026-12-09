import type { UiRequestView as UiRequest } from "../../shared/agent";
import { splitReviewReason } from "../../shared/approval-reason";
import type { ApprovalChoice } from "./approval-bar";

type Translate = (key: string, values?: Record<string, string | number>) => string;

/** One plain-language line on the approval card. Keys resolve against the
 *  active UI locale; params carry only short facts parsed from the tool
 *  input. */
export type ToolApprovalBullet = {
  key: string;
  params?: Record<string, string>;
};

export type ToolApprovalExplanation = {
  /** Action name key; the card renders 允许“{{action}}”？ around it. */
  actionKey: string;
  bullets: ToolApprovalBullet[];
};

function parseToolInput(
  args: string | undefined,
): Record<string, unknown> | null {
  if (!args?.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(args);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      return parsed as Record<string, unknown>;
  } catch {
    /* The generic card stays available for malformed arguments. */
  }
  return null;
}

const COMPUTER_ACTIONS: Record<string, string> = {
  list_apps: "toolExplain.computerListApps",
  list_windows: "toolExplain.computerListWindows",
  list_displays: "toolExplain.computerListDisplays",
  open_app: "toolExplain.computerOpenApp",
  observe: "toolExplain.computerObserve",
  act: "toolExplain.computerAct",
  act_sequence: "toolExplain.computerActSequence",
  screenshot: "toolExplain.computerScreenshot",
  preview: "toolExplain.computerPreview",
  release: "toolExplain.computerRelease",
};

const GESTURES: Record<string, string> = {
  click: "toolExplain.gestureClick",
  double_click: "toolExplain.gestureDoubleClick",
  move: "toolExplain.gestureMove",
  type: "toolExplain.gestureType",
  key: "toolExplain.gestureKey",
  scroll: "toolExplain.gestureScroll",
  drag: "toolExplain.gestureDrag",
};

const READ_ONLY_COMPUTER_ACTIONS = new Set([
  "list_apps",
  "list_windows",
  "list_displays",
  "observe",
  "screenshot",
  "preview",
]);

/** The single built-in CUA tool mixes reads and input; classify by the
 *  normalized action so the card states what will actually run instead of a
 *  generic sensitive-capability note. */
function explainComputerTool(
  input: Record<string, unknown>,
): ToolApprovalExplanation | null {
  const action = typeof input.action === "string" ? input.action : "";
  const actionKey = COMPUTER_ACTIONS[action];
  if (!actionKey) return null;
  if (action === "act") return explainComputerAct(input, actionKey);
  const bullets: ToolApprovalBullet[] = [];
  if (action === "act_sequence") {
    const gestures = Array.isArray(input.gestures) ? input.gestures.length : 0;
    if (gestures > 0)
      bullets.push({
        key: "toolExplain.computerSequenceFact",
        params: { count: String(gestures) },
      });
    if (Array.isArray(input.checkpoints) && input.checkpoints.length > 0)
      bullets.push({ key: "toolExplain.computerCheckpointFact" });
  }
  if (READ_ONLY_COMPUTER_ACTIONS.has(action)) {
    bullets.push({ key: "toolExplain.computerReadFact" });
  } else {
    bullets.push({ key: "toolExplain.inputEffect" });
    bullets.push({ key: "toolExplain.computerBoundary" });
  }
  return { actionKey, bullets };
}

function explainComputerAct(
  input: Record<string, unknown>,
  fallbackActionKey: string,
): ToolApprovalExplanation {
  const gesture =
    input.gesture && typeof input.gesture === "object" && !Array.isArray(input.gesture)
      ? (input.gesture as Record<string, unknown>)
      : null;
  const gestureType =
    gesture && typeof gesture.type === "string" ? gesture.type : "";
  const at =
    gesture && gesture.at && typeof gesture.at === "object" && !Array.isArray(gesture.at)
      ? (gesture.at as Record<string, unknown>)
      : null;
  const bullets: ToolApprovalBullet[] = [];
  if (at && typeof at.elementRef === "string") {
    bullets.push({
      key: "toolExplain.targetElement",
      params: { ref: at.elementRef },
    });
  } else if (at && typeof at.label === "string" && at.label) {
    bullets.push({ key: "toolExplain.targetLabel", params: { label: at.label } });
  } else if (at && typeof at.x === "number" && typeof at.y === "number") {
    bullets.push({
      key: "toolExplain.targetPoint",
      params: { x: String(at.x), y: String(at.y) },
    });
  }
  if (input.delivery === "foreground")
    bullets.push({ key: "toolExplain.deliveryForeground" });
  bullets.push({
    key: gestureType === "type" ? "toolExplain.typeEffect" : "toolExplain.inputEffect",
  });
  bullets.push({ key: "toolExplain.computerBoundary" });
  return { actionKey: GESTURES[gestureType] ?? fallbackActionKey, bullets };
}

const CUA_DRIVER_BROWSER_ACTIONS: Record<string, string> = {
  browser_click: "toolExplain.mcpBrowserClick",
  browser_type: "toolExplain.mcpBrowserType",
  browser_navigate: "toolExplain.mcpBrowserNavigate",
  browser_pointer: "toolExplain.mcpBrowserPointer",
  browser_select: "toolExplain.mcpBrowserSelect",
  browser_dialog: "toolExplain.mcpBrowserDialog",
};

/** The cua-driver browser tools act on one page each time; state the target,
 *  the generic side effects and the page boundary. */
function explainCuaDriverTool(
  action: string,
  input: Record<string, unknown>,
): ToolApprovalExplanation | null {
  const actionKey = CUA_DRIVER_BROWSER_ACTIONS[action];
  if (!actionKey) return null;
  const bullets: ToolApprovalBullet[] = [];
  if (action === "browser_click") {
    if (typeof input.ref === "string" && input.ref) {
      bullets.push({
        key: "toolExplain.browserTargetElement",
        params: { ref: input.ref },
      });
    } else if (typeof input.x === "number" && typeof input.y === "number") {
      bullets.push({
        key: "toolExplain.browserTargetPoint",
        params: { x: String(input.x), y: String(input.y) },
      });
    } else {
      bullets.push({ key: "toolExplain.browserClickNoTarget" });
    }
  } else if (action === "browser_type") {
    bullets.push({ key: "toolExplain.browserTypeFact" });
  } else if (action === "browser_navigate" && typeof input.url === "string" && input.url) {
    bullets.push({
      key: "toolExplain.browserNavigateFact",
      params: { url: input.url },
    });
  }
  if (action !== "browser_navigate")
    bullets.push({ key: "toolExplain.browserEffect" });
  bullets.push({ key: "toolExplain.browserBoundary" });
  return { actionKey, bullets };
}

/** Explain one tool approval in plain language. The built-in CUA tool and the
 *  cua-driver browser tools carry parameter-aware copy; every other tool
 *  returns null and keeps the existing generic card. */
export function explainToolApproval(
  toolName: string,
  toolArgs: string | undefined,
): ToolApprovalExplanation | null {
  const input = parseToolInput(toolArgs);
  if (!input) return null;
  if (toolName === "computer") return explainComputerTool(input);
  if (toolName.startsWith("mcp__cua-driver__"))
    return explainCuaDriverTool(toolName.slice("mcp__cua-driver__".length), input);
  return null;
}

/** Compute the policy reason line beside the card. The reviewer answers in
 *  prose; keep only its conclusion beside the card and move the rest,
 *  including the scope note, into details. */
export function approvalCardReason(
  request: UiRequest,
  toolName: string,
  primary: ApprovalChoice | undefined,
  scopes: ApprovalChoice[],
  t: Translate,
): { reason: string; reasonDetail: string } {
  const reviewReason =
    request.approvalPolicy?.reasonCode === "auto-review"
      ? request.approvalPolicy.reason
      : undefined;
  const fullReason = ["run_scoped_command", "scoped_file_write"].includes(
    toolName,
  )
    ? request.i18n?.message
      ? t(request.i18n.message.key, request.i18n.message.params)
      : request.message
    : request.approvalPolicy?.reasonCode === "auto-review"
      ? [
          reviewReason ?? t("approval.reviewUnavailable"),
          ...(primary?.labelKey === "approval.allowEvalSession"
            ? [t("approval.evalSessionScope")]
            : []),
        ].join("\n")
      : primary?.labelKey === "approval.allowEvalSession" ||
          (toolName === "eval" &&
            scopes.some((choice) => choice.id === "allow-session"))
        ? t("approval.evalSessionScope")
        : request.approvalPolicy?.reasonCode === "outside-workspace"
          ? ""
          : request.approvalPolicy?.reasonCode
            ? t(`approval.reasons.${request.approvalPolicy.reasonCode}`)
            : scopes.length === 0
              ? t("approval.reasons.unverified-identity")
              : toolName === "write" || toolName === "edit"
                ? t("approval.fileScope")
                : toolName === "bash"
                  ? t("approval.shellScope")
                  : "";
  const { head, rest } = reviewReason
    ? splitReviewReason(fullReason)
    : { head: fullReason, rest: "" };
  const reason = reviewReason ? `${t("approval.reviewPrefix")}${head}` : head;
  return { reason, reasonDetail: rest };
}
