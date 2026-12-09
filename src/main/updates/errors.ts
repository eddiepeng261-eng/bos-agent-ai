import type { PreInstallUpdateError, UpdatePreparationFailure } from "../../shared/updates";
import type { DesktopLogFields } from "../desktop-log";
import { diagnosticsSessionReference } from "../diagnostics/omp-adapter";

export type UpdateErrorCode =
  | "sdk_unavailable"
  | "sdk_release_invalid"
  | "sdk_call_failed"
  | "sdk_response_invalid"
  | "sdk_rejected"
  | "release_mismatch"
  | "renderer_unavailable"
  | "prepare_timeout"
  | "draft_save_failed"
  | "verify_timeout"
  | "verify_cancelled"
  | "shutdown_services_failed"
  | "shutdown_timeout";

/** Safe classification only; never embeds raw SDK responses, URLs or drafts. */
export class UpdateError extends Error {
  constructor(
    readonly code: UpdateErrorCode,
    readonly preparationFailure?: UpdatePreparationFailure,
  ) {
    super(code);
    this.name = "UpdateError";
  }
}

const NATIVE_CODES = new Set([
  "ENOTFOUND", "EAI_AGAIN", "ETIMEDOUT", "ECONNRESET", "ECONNREFUSED",
  "ENETUNREACH", "EHOSTUNREACH", "ENOSPC", "EACCES", "EPERM", "ENOENT",
  "ERR_UPDATER_CHECKSUM_MISMATCH", "ERR_UPDATER_INVALID_SIGNATURE",
  "ERR_UPDATER_INVALID_UPDATE_INFO", "ERR_UPDATER_LATEST_VERSION_NOT_FOUND",
  "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND", "ERR_UPDATER_NO_FILES_PROVIDED",
  "ERR_UPDATER_ASSET_NOT_FOUND", "ERR_UPDATER_ZIP_FILE_NOT_FOUND",
]);

const NETWORK_GROUPS: readonly (readonly [string, readonly string[]])[] = [
  ["dns", ["ENOTFOUND", "EAI_AGAIN", "ERR_NAME_NOT_RESOLVED", "ERR_NAME_RESOLUTION_FAILED"]],
  ["timeout", ["ETIMEDOUT", "ERR_TIMED_OUT", "ERR_CONNECTION_TIMED_OUT"]],
  ["connection", ["ECONNRESET", "ECONNREFUSED", "ENETUNREACH", "EHOSTUNREACH",
    "ERR_CONNECTION_RESET", "ERR_CONNECTION_REFUSED", "ERR_CONNECTION_CLOSED",
    "ERR_CONNECTION_FAILED", "ERR_ADDRESS_UNREACHABLE", "ERR_INTERNET_DISCONNECTED", "ERR_NETWORK_CHANGED"]],
  ["proxy", ["ERR_PROXY_CONNECTION_FAILED", "ERR_TUNNEL_CONNECTION_FAILED", "ERR_SOCKS_CONNECTION_FAILED",
    "ERR_PROXY_AUTH_REQUESTED", "ERR_NO_SUPPORTED_PROXIES"]],
  ["tls", ["CERT_HAS_EXPIRED", "DEPTH_ZERO_SELF_SIGNED_CERT", "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
    "ERR_TLS_CERT_ALTNAME_INVALID", "ERR_CERT_AUTHORITY_INVALID", "ERR_CERT_DATE_INVALID",
    "ERR_CERT_COMMON_NAME_INVALID", "ERR_CERT_REVOKED", "ERR_CERT_INVALID", "ERR_SSL_PROTOCOL_ERROR"]],
  ["cancelled", ["ABORT_ERR", "ERR_ABORTED"]],
];
const NETWORK_CODES: Readonly<Record<string, string>> = Object.fromEntries(
  NETWORK_GROUPS.flatMap(([category, codes]) => codes.map(code => [code, category])),
);

const SQUIRREL_PATTERNS: readonly (readonly [RegExp, string])[] = [
  [/code failed to satisfy specified code requirement/i, "squirrel_signature_requirement_failed"],
  [/code signature.*did not pass validation|could not get code signature/i, "squirrel_code_signature"],
  [/cannot update while running on a read-only volume/i, "squirrel_read_only_volume"],
  [/permission denied|don['’]t have permission/i, "squirrel_permission_denied"],
  [/could not unzip|valid bundle|not a valid bundle/i, "squirrel_invalid_bundle"],
  [/\bshipit\b/i, "squirrel_shipit_failed"],
];

function nativeCode(code: unknown, message: unknown): string {
  if (typeof code === "string" && (NATIVE_CODES.has(code) || Object.hasOwn(NETWORK_CODES, code))) return code;
  // Electron net and Squirrel.Mac errors commonly expose only a message. Extract a bounded,
  // allowlisted code; never retain the request URL, local path, or arbitrary text.
  if (typeof message !== "string") return "unknown";
  if (message === "Request timed out") return "ETIMEDOUT";
  const chromium = /^net::(ERR_[A-Z_]+)(?:$|[\s:])/.exec(message.slice(0, 128))?.[1];
  if (chromium && Object.hasOwn(NETWORK_CODES, chromium)) return chromium;
  const bounded = message.slice(0, 512);
  for (const [pattern, classified] of SQUIRREL_PATTERNS) {
    if (pattern.test(bounded)) return classified;
  }
  return "unknown";
}

export function classifyPreInstallError(error: unknown): PreInstallUpdateError {
  const code = String(updateErrorFields(error).errorCode ?? "unknown");
  if (
    code === "squirrel_signature_requirement_failed" ||
    code === "squirrel_code_signature" ||
    code === "ERR_UPDATER_INVALID_SIGNATURE"
  ) {
    return "install_signature";
  }
  if (code === "squirrel_read_only_volume") return "install_readonly";
  if (code === "squirrel_permission_denied" || code === "EACCES" || code === "EPERM") {
    return "install_permission";
  }
  return "install_verify";
}

export function updateErrorFields(error: unknown): DesktopLogFields {
  try {
    if (error instanceof UpdateError) {
      const failure = error.preparationFailure;
      return {
        errorCode: error.code,
        ...(failure && {
          reasonCode: failure.reason,
          composer: failure.composer ?? null,
          targetScope: failure.targetScope ?? null,
          sessionRef: failure.sessionId ? diagnosticsSessionReference(failure.sessionId) : null,
        }),
      };
    }
    if (!error || typeof error !== "object") return { errorCode: "unknown" };
    const { code, statusCode, message } = error as { code?: unknown; statusCode?: unknown; message?: unknown };
    if (typeof statusCode === "number" && Number.isInteger(statusCode) && statusCode >= 100 && statusCode <= 599) {
      return { errorCode: "http_error", httpStatus: statusCode };
    }
    const errorCode = nativeCode(code, message);
    return { errorCode, ...(Object.hasOwn(NETWORK_CODES, errorCode) && { errorCategory: NETWORK_CODES[errorCode] }) };
  } catch {
    return { errorCode: "unknown" };
  }
}

/** Only classified transient read failures may be retried, never authorization or validation. */
export function isTransientUpdateError(error: unknown): boolean {
  const fields = updateErrorFields(error);
  return ["dns", "timeout", "connection"].includes(String(fields.errorCategory)) ||
    ["ERR_PROXY_CONNECTION_FAILED", "ERR_TUNNEL_CONNECTION_FAILED", "ERR_SOCKS_CONNECTION_FAILED"].includes(String(fields.errorCode)) ||
    (fields.errorCode === "http_error" && [408, 429, 502, 503, 504].includes(Number(fields.httpStatus)));
}
