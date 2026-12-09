import { z } from "zod";
import { diagnosticFailureReferenceSchema } from './application-errors.js';

const USER_ERROR_PREFIX = "BOSAGENT_USER_ERROR_V1:";

export const userErrorSchema = z
  .object({
    kind: z.enum(["cancelled", "denied", "unavailable", "failed"]),
    outcome: z.enum(["not_started", "not_completed", "unknown"]),
    reason: z.string().trim().min(1).max(500),
    projectNames: z.array(z.string().trim().min(1).max(100)).min(1).max(10).readonly().optional(),
    diagnostic: diagnosticFailureReferenceSchema.optional(),
    code: z.enum(["queue_changed", "workspace_missing", "config_changed", "model_unavailable", "attachment_too_large", "attachment_too_many", "secure_storage_unavailable", "secure_storage_access_failed", "sdk_project_pin_unconfirmed", "sdk_project_order_changed", "sdk_project_order_unconfirmed", "sdk_project_order_overflow"]).optional(),
  })
  .strict();

export type UserError = z.infer<typeof userErrorSchema>;
export type UserErrorOutcome = UserError["outcome"];

export function isCredentialStorageError(error: unknown): boolean {
  const code = parseUserFacingError(error)?.code;
  return code === "secure_storage_unavailable" || code === "secure_storage_access_failed";
}

export class UserFacingError extends Error {
  readonly detail: UserError;

  constructor(detail: UserError, cause?: unknown) {
    const parsed = userErrorSchema.parse(detail);
    super(`${USER_ERROR_PREFIX}${JSON.stringify(parsed)}`, cause === undefined ? undefined : { cause });
    this.name = "UserFacingError";
    this.detail = parsed;
  }
}

export function parseUserFacingError(error: unknown): UserError | null {
  if (error instanceof UserFacingError) return error.detail;
  const message = error instanceof Error ? error.message : "";
  // Electron serializes errors thrown by ipcMain.handle into a new Error and
  // prefixes the original name/message with "Error invoking remote method".
  // Accept only the known Main error class marker and still validate the
  // complete payload against the strict schema below.
  const marker = message.startsWith(USER_ERROR_PREFIX)
    ? USER_ERROR_PREFIX
    : message.match(/(?:^|: )UserFacingError: (BOSAGENT_USER_ERROR_V1:)/u)?.[1];
  if (!marker) return null;
  const payloadStart = message.indexOf(marker) + marker.length;
  try {
    const parsed = userErrorSchema.safeParse(
      JSON.parse(message.slice(payloadStart)),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function ensureUserFacingError(
  error: unknown,
  outcome: UserErrorOutcome,
): UserFacingError {
  const existing = parseUserFacingError(error);
  if (existing)
    return new UserFacingError({ ...existing, outcome }, error);
  const reason = extractErrorReason(error) || "操作失败";
  const normalized = reason.length > 0 ? reason.slice(0, 500) : "操作失败";
  return new UserFacingError({
    kind: classifyError(normalized),
    outcome,
    reason: normalized,
  }, error);
}

export function formatUserFacingError(
  error: unknown,
  translate: (key: string) => string,
): string {
  const detail = parseUserFacingError(error) ?? inferUserError(error);
  if (!detail) {
    const reason = extractErrorReason(error);
    return reason || translate("app.operationFailed");
  }
  const prefix = translate(`app.operation${capitalize(detail.kind)}`);
  const outcome = translate(`app.operation${capitalizeOutcome(detail.outcome)}`);
  const explanation = detail.code === "queue_changed" ? translate("chat.queueChanged")
    : detail.code === "workspace_missing" ? translate("sessionList.folderMissing")
    : detail.code === "sdk_project_pin_unconfirmed" ? translate("sessionList.projectPinUnconfirmed")
    : detail.code === "sdk_project_order_changed" ? translate("sessionList.projectOrderChanged")
    : detail.code === "sdk_project_order_unconfirmed" && detail.projectNames
      ? `${translate("sessionList.projectOrderUnconfirmed")} (${detail.projectNames.join(", ")})`
    : detail.code === "sdk_project_order_overflow" ? translate("sessionList.projectOrderOverflow")
    : detail.reason;
  const reason = /[。！？.!?]$/.test(explanation) ? explanation : `${explanation}。`;
  return `${prefix}${reason}${outcome}`;
}

export function userFacingErrorText(error: unknown): string {
  const detail = parseUserFacingError(error);
  if (!detail)
    return extractErrorReason(error) || "操作失败";
  const outcome = detail.outcome === "not_started"
    ? "本次请求未发送。"
    : detail.outcome === "not_completed"
      ? "操作未完成，请检查当前状态后重试。"
      : "请检查当前状态后重试。";
  const reason = /[。！？.!?]$/.test(detail.reason)
    ? detail.reason
    : `${detail.reason}。`;
  return `${reason}${outcome}`;
}

function extractErrorReason(error: unknown): string {
  if (error instanceof z.ZodError) {
    const messages = error.issues
      .map((issue) => issue.message.trim())
      .filter(Boolean);
    if (messages.length > 0) return [...new Set(messages)].join("；");
  }
  if (!(error instanceof Error)) return "";
  const trimmed = error.message.trim();
  const stripped = trimmed.replace(
    /^Error invoking remote method '[^']+':\s*(?:[A-Za-z0-9_$]*Error:\s*)?/,
    "",
  );
  const zodMatch = stripped.match(/ZodError:\s*(\[[\s\S]*\])$/);
  const jsonCandidate =
    zodMatch?.[1] ??
    (stripped.startsWith("[") && stripped.endsWith("]") ? stripped : "");
  if (jsonCandidate) {
    try {
      const parsed: unknown = JSON.parse(jsonCandidate);
      if (Array.isArray(parsed)) {
        const messages = parsed
          .map((item) =>
            item &&
            typeof item === "object" &&
            "code" in item &&
            typeof item.code === "string" &&
            "message" in item &&
            typeof item.message === "string"
              ? item.message.trim()
              : "",
          )
          .filter(Boolean);
        if (messages.length > 0) return [...new Set(messages)].join("；");
      }
    } catch {
      // Fall through to stripped error message.
    }
  }
  return stripped || trimmed;
}

function classifyError(message: string): UserError["kind"] {
  if (/cancel|取消|停止|中断/i.test(message)) return "cancelled";
  if (/denied|forbidden|permission|unauthorized|拒绝|不允许|权限|钥匙串|安全存储/i.test(message))
    return "denied";
  if (/unavailable|不可用|不可访问|不存在|未找到/i.test(message)) return "unavailable";
  return "failed";
}

function inferUserError(error: unknown): UserError | null {
  const reason = extractErrorReason(error);
  if (!reason) return null;
  const kind = classifyError(reason);
  return kind === "failed" ? null : { kind, outcome: "unknown", reason: reason.slice(0, 500) };
}

function capitalize(value: UserError["kind"]): string {
  return value[0]!.toUpperCase() + value.slice(1);
}

function capitalizeOutcome(value: UserError["outcome"]): string {
  return value === "not_started"
    ? "NotStarted"
    : value === "not_completed"
      ? "NotCompleted"
      : "OutcomeUnknown";
}
