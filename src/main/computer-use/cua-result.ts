import type { CuaErrorCode, CuaResult, CuaValue, CuaStep, CuaCheckpointResult } from "../../shared/cua-computer";
import { cuaErrorMessage } from "./cua-driver";
import type { CuaApprovalDecision } from "./cua-desktop-contract";

export const CUA_IN_FLIGHT_MESSAGE = "本轮已有电脑操作在执行。请等它返回后再逐个调用。";

export function isFailure(value: CuaValue | CuaResult): value is CuaResult {
  return "ok" in value;
}

export function acquireCode(reason: "denied" | "busy" | "user_control" | "stopped" | "disconnected" | "unavailable"): CuaErrorCode {
  switch (reason) {
    case "busy": return "COMPUTER_BUSY";
    case "user_control": return "COMPUTER_USER_CONTROL";
    case "denied": return "UNAUTHORIZED";
    case "stopped": return "CANCELLED";
    case "disconnected": return "OUTCOME_UNKNOWN";
    case "unavailable": return "DESKTOP_UNAVAILABLE";
  }
}

export function rejectCuaApproval(code: CuaErrorCode): CuaApprovalDecision {
  return {
    kind: "reject",
    appKey: null,
    appName: null,
    message: cuaErrorMessage(code),
    ...(code === "COMPUTER_BUSY" ? { reasonCode: "computer_busy" } : {}),
  };
}

export function refusedCode(code: string | null): CuaErrorCode {
  const value = (code ?? "").toLowerCase();
  if (value.includes("permission") || value.includes("tcc")) return "PERMISSION_DENIED";
  if (value.includes("activation") || value.includes("focus")) return "ACTIVATION_BLOCKED";
  if (value.includes("window")) return "TARGET_CLOSED";
  if (value.includes("unsupported")) return "UNSUPPORTED_OPERATION";
  if (value.includes("stale")) return "STALE_OBSERVATION";
  return "ACTIVATION_BLOCKED";
}

export function failure(
  code: CuaErrorCode,
  outcome: "not_executed" | "unknown" = "not_executed",
  message?: string,
  steps?: CuaStep[],
  checkpoints?: CuaCheckpointResult[],
): CuaResult {
  return {
    ok: false,
    ...(steps ? { steps } : {}),
    ...(checkpoints ? { checkpoints } : {}),
    error: { code, message: message ?? cuaErrorMessage(code), retryable: false, outcome },
  };
}

