import { z } from "zod";

// Main/Bun private protocol. Never export these credentials through preload.
export const oauthProviderSchema = z.enum([
  "openai-codex",
  "anthropic",
  "xai-oauth",
]);
const privateString = z
  .string()
  .min(1)
  .max(16384)
  .refine((value) => !/[\u0000\r\n]/.test(value));
const identityString = z
  .string()
  .max(2048)
  .refine((value) => !/[\u0000\r\n]/.test(value));
export const oauthCredentialSchema = z
  .object({
    type: z.literal("oauth"),
    access: privateString,
    refresh: privateString,
    expires: z.number().finite().nonnegative(),
    enterpriseUrl: identityString.optional(),
    projectId: identityString.optional(),
    email: identityString.optional(),
    accountId: identityString.optional(),
    apiEndpoint: identityString.optional(),
    orgId: identityString.optional(),
    orgName: identityString.optional(),
    authorizedAt: z.number().finite().nonnegative().optional(),
  })
  .strict();
export const oauthRevisionSchema = z
  .number()
  .int()
  .min(0)
  .max(Number.MAX_SAFE_INTEGER - 1);
export type OAuthCredential = z.infer<typeof oauthCredentialSchema>;
export type OmpOAuthProvider = z.infer<typeof oauthProviderSchema>;
export const OAUTH_DOCUMENT_LIMIT = 128 * 1024;

// Content-free failure facts only; native error messages and tokens stay private.
export const oauthFailureSchema = z.object({
  phase: z.enum(["native_login", "vault_commit"]),
  reason: z.enum(["timeout", "network", "token_exchange", "invalid_response", "unknown"]),
  httpStatus: z.number().int().min(400).max(599).optional(),
  rejection: z.enum(["invalid_grant", "invalid_client", "invalid_request", "access_denied",
    "unauthorized_client", "unsupported_grant_type", "invalid_scope",
    "unsupported_country_region_territory", "html_response"]).optional(),
}).strict();
export type OAuthFailure = z.infer<typeof oauthFailureSchema>;
export class OAuthOperationError extends Error {
  constructor(readonly failure: OAuthFailure) {
    const status = failure.httpStatus
      ? `（HTTP ${failure.httpStatus}${failure.rejection ? `；${failure.rejection}` : ""}）` : "";
    super(failure.phase === "vault_commit"
      ? "账号授权已完成，但保存授权失败。请重试；若仍失败，请打开 Doctor 保存诊断记录。"
      : failure.reason === "network" || failure.reason === "timeout"
        ? "账号授权连接失败或超时。请检查网络及应用代理设置后重试。"
        : failure.reason === "token_exchange"
          ? failure.httpStatus === 403
            ? `授权令牌交换请求被拒绝${status}。请检查应用代理和网络出口，并确认账号访问权限后重新授权；若仍失败，请打开 Doctor 保存诊断记录。`
            : `服务商未完成授权令牌交换${status}。请重新授权；若仍失败，请打开 Doctor 保存诊断记录。`
          : "账号授权未完成。请重试；若仍失败，请打开 Doctor 保存诊断记录。");
  }
}

const requestId = z.string().uuid();
const envelope = { requestId, providerId: oauthProviderSchema };
export const oauthHelperCommandSchema = z.discriminatedUnion("type", [
  z
    .object({
      ...envelope,
      type: z.literal("init"),
      revision: oauthRevisionSchema,
      credential: oauthCredentialSchema.nullable(),
    })
    .strict(),
  z
    .object({
      ...envelope,
      type: z.literal("login"),
      attemptId: requestId,
      method: z.enum(["browser", "device_code"]),
    })
    .strict(),
  z
    .object({ ...envelope, type: z.literal("cancel"), attemptId: requestId })
    .strict(),
  z
    .object({
      ...envelope,
      type: z.literal("broker"),
      method: z.enum(["GET", "POST"]),
      path: z.string().max(256),
    })
    .strict(),
  z
    .object({ ...envelope, type: z.literal("models"), refresh: z.boolean() })
    .strict(),
  z.object({ ...envelope, type: z.enum(["flush", "close"]) }).strict(),
  z
    .object({
      ...envelope,
      type: z.literal("commitAck"),
      ok: z.boolean(),
      revision: oauthRevisionSchema.optional(),
    })
    .strict(),
]);
export const oauthHelperEventSchema = z.discriminatedUnion("type", [
  z
    .object({
      ...envelope,
      type: z.literal("result"),
      ok: z.boolean(),
      body: z.unknown().optional(),
      failure: oauthFailureSchema.optional(),
    })
    .strict(),
  z
    .object({
      ...envelope,
      type: z.literal("persist"),
      revision: oauthRevisionSchema,
      credential: oauthCredentialSchema.nullable(),
      attemptId: requestId.optional(),
    })
    .strict(),
  z
    .object({
      providerId: oauthProviderSchema,
      type: z.literal("auth"),
      attemptId: requestId,
      url: z.string().max(4096),
      instructions: z.string().max(2048).optional(),
    })
    .strict(),
  z
    .object({
      providerId: oauthProviderSchema,
      type: z.literal("progress"),
      attemptId: requestId,
    })
    .strict(),
]);
export type OAuthHelperCommand = z.infer<typeof oauthHelperCommandSchema>;
export type OAuthHelperEvent = z.infer<typeof oauthHelperEventSchema>;

export function parseOAuthCredential(raw: unknown): OAuthCredential {
  const result = oauthCredentialSchema.safeParse(raw);
  if (!result.success) throw new Error("OAuth 凭据格式无效。");
  return result.data;
}
export function parseOAuthProvider(raw: unknown): OmpOAuthProvider {
  const result = oauthProviderSchema.safeParse(raw);
  if (!result.success) throw new Error("OAuth 供应商无效。");
  return result.data;
}
export function parseOAuthRevision(raw: unknown): number {
  const result = oauthRevisionSchema.safeParse(raw);
  if (!result.success) throw new Error("OAuth 凭据版本无效。");
  return result.data;
}
