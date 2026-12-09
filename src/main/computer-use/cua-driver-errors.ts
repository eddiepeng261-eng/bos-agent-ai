import { asRecord, safeWindowId, structuredOf } from "./cua-catalog";
import type { CuaErrorCode } from "../../shared/cua-computer";

export const CUA_ERROR_MESSAGES: Record<CuaErrorCode, string> = {
  COMPUTER_BUSY: "这次操作未执行，因为另一项任务占用了电脑。等该任务结束或释放控制权后，可以重试。",
  COMPUTER_USER_CONTROL: "你正在接管电脑，请先恢复后再继续。",
  MODE_DENIED: "当前模式不允许操作电脑。",
  UNAUTHORIZED: "电脑控制尚未授权，请先在设置中开启 Computer Use。",
  // Platform-neutral: the same codes are shown on all three desktops, so the
  // copy names the Driver rather than a macOS-only app bundle or settings pane.
  DRIVER_NOT_FOUND: "未检测到 Cua Driver，请先按当前平台说明安装。",
  DRIVER_DISCONNECTED: "Cua Driver 服务连接失败。请在 Computer Use 设置中检查执行端。",
  DRIVER_INCOMPATIBLE: "Cua Driver 版本或接口不兼容，请按配置说明处理。",
  DESKTOP_UNAVAILABLE: "当前没有可用的交互桌面，请解锁屏幕或从桌面登录后重试。",
  PERMISSION_DENIED: "Cua Driver 缺少操作系统要求的屏幕录制或辅助功能权限。",
  TARGET_CLOSED: "目标窗口已关闭，请重新查找。",
  STALE_OBSERVATION: "观察结果已过期，请重新观察目标窗口。",
  ACTIVATION_BLOCKED: "输入未能送到目标窗口。",
  CAPTURE_FAILED: "未能取得有效画面。",
  TIMEOUT: "电脑操作超时，未确认是否已执行。",
  OUTCOME_UNKNOWN: "电脑操作结果未知，请重新观察后再决定。",
  ARTIFACT_LIMIT: "截图超出大小或数量上限。",
  INVALID_REQUEST: "电脑操作请求无效。",
  UNSUPPORTED_OPERATION: "当前 Driver 不支持该操作。",
  MODEL_IMAGE_UNSUPPORTED: "当前模型无法接收图片，请改用文字观察或换用支持图像的模型。",
  CANCELLED: "电脑操作已取消。",
  DRIVER_ERROR: "电脑执行端返回错误。",
  STALE_EPOCH: "电脑控制权已变更，请重新观察。",
};

export function cuaErrorMessage(code: CuaErrorCode): string {
  return CUA_ERROR_MESSAGES[code];
}

export class CuaDriverFault extends Error {
  readonly code: CuaErrorCode;
  readonly outcome: "not_executed" | "unknown";
  constructor(code: CuaErrorCode, outcome: "not_executed" | "unknown" = "not_executed") {
    super(CUA_ERROR_MESSAGES[code]);
    this.name = "CuaDriverFault";
    this.code = code;
    this.outcome = outcome;
  }
}

/** Native daemon lifecycle guard rejected the call before tool dispatch. */
export class CuaSessionEndedFault extends CuaDriverFault {
  constructor() { super("STALE_OBSERVATION", "not_executed"); }
}

/** Native accepted the activation request but did not prove its full window order. */
export class CuaPartialActivationFault extends CuaDriverFault {
  constructor(readonly exactFocus = false) { super("ACTIVATION_BLOCKED", "unknown"); }
}

export function parsePartialActivation(data: Record<string, unknown> | null, args: Record<string, unknown>,
  platform: NodeJS.Platform): CuaPartialActivationFault | undefined {
  const source = data ? structuredOf(data) : {};
  if (source.code !== "bring_to_front_exact_window_unverified" || source.status !== "partial" ||
      source.request_accepted !== true || source.activated !== false || source.pid !== args.pid ||
      String(source.window_id) !== String(args.window_id)) return;

  const exact = asRecord(source.exact_window_effect);
  const observed = asRecord(source.observed);
  const sibling = safeWindowId(observed?.process_front_window_on_display);
  const target = safeWindowId(args.window_id);
  // Window order and keyboard focus are separate facts. A visible exact window
  // can own focus while a sibling stays above it. The Driver still owns delivery.
  const exactFocus = platform === "darwin" && target !== null && sibling !== null && sibling > 0n && sibling !== target &&
    source.process_activated === true && exact?.verified === false && exact.focused === true &&
    exact.target_visible_ordinary === true && exact.front_in_process_on_display === false &&
    observed?.front_process_matches_target === true && observed.frontmost_pid === args.pid &&
    safeWindowId(observed.focused_window_id) === target;
  return new CuaPartialActivationFault(exactFocus);
}

export function isEndedSessionRefusal(tool: string, stderr: string, data?: Record<string, unknown> | null): boolean {
  if (stderr.trim().startsWith(`session has ended; tool call '${tool}' was rejected. `)) return true;
  const source = data ? structuredOf(data) : {};
  const refusal = source.refusal;
  return source.status === "refused" && typeof refusal === "object" && refusal !== null &&
    "code" in refusal && refusal.code === "session_ended";
}

/**
 * Fixed, redacted mapping from Driver text to BosAgent codes. Raw Driver output
 * never becomes user copy; only the category leaves this function. The
 * vocabulary mirrors the reference integration's proven table.
 */
export function mapDriverFailure(text: string): CuaErrorCode {
  const value = text.toLowerCase();
  if (value.includes("daemon is not running") || value.includes("connection refused") || value.includes("econnrefused"))
    return "DRIVER_DISCONNECTED";
  if (value.includes("stale") || value.includes("snapshot") || value.includes("px_frame_mismatch") ||
      value.includes("capture_expired") || value.includes("capture_not_found") || value.includes("screenshot_context_missing"))
    return "STALE_OBSERVATION";
  if (
    value.includes("landed_on_target") ||
    value.includes("background_unavailable") ||
    value.includes("foreground_unavailable") ||
    value.includes("bring_to_front_exact_window_unverified") ||
    value.includes("bring_to_front_process_unverified") ||
    value.includes("foreground_reject")
  )
    return "ACTIVATION_BLOCKED";
  if (
    value.includes("window_id_not_found") ||
    value.includes("window_owner_pid_mismatch") ||
    value.includes("invalid window") ||
    value.includes("no on-screen")
  )
    return "TARGET_CLOSED";
  if (value.includes("capture") || value.includes("screenshot")) return "CAPTURE_FAILED";
  if (value.includes("permission") || value.includes("access") || value.includes("tcc"))
    return "PERMISSION_DENIED";
  if (value.includes("screen_locked") || value.includes("no_desktop")) return "DESKTOP_UNAVAILABLE";
  if (value.includes("unsupported") || value.includes("not_supported")) return "UNSUPPORTED_OPERATION";
  if (value.includes("timed out") || value.includes("timeout")) return "TIMEOUT";
  return "DRIVER_ERROR";
}

/** Structured Driver preflight refusal, before any coordinates can be dispatched. */
export function missingScreenshotContext(data: Record<string, unknown> | null): boolean {
  if (!data) return false;
  const source = structuredOf(data);
  return source.code === "screenshot_context_missing";
}
