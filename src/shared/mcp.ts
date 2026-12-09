import { z } from "zod";

const secretRefSchema = z
  .object({ secret: z.string().min(1).max(200) })
  .strict();
const envValueSchema = z.union([z.string().max(20000), secretRefSchema]);

export const mcpTransportSchema = z.enum(["stdio", "streamable-http"]);

export const mcpServerConfigSchema = z
  .object({
    enabled: z.boolean().default(true),
    transport: mcpTransportSchema,
    command: z.string().min(1).max(500).optional(),
    args: z.array(z.string().max(500)).max(50).optional(),
    url: z.string().url().max(2000).optional(),
    env: z.record(z.string().min(1).max(120), envValueSchema).optional(),
    headers: z.record(z.string().min(1).max(120), envValueSchema).optional(),
    /** OAuth 2.1 授权；仅 HTTP 服务器。缺省按原有行为工作。 */
    auth: z.literal("oauth").optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.transport === "stdio" && !value.command) {
      ctx.addIssue({
        code: "custom",
        message: "stdio 传输需要填写 command。",
        path: ["command"],
      });
    }
    if (value.transport === "streamable-http" && !value.url) {
      ctx.addIssue({
        code: "custom",
        message: "HTTP 传输需要填写 url。",
        path: ["url"],
      });
    }
    if (value.transport === "stdio" && value.auth === "oauth") {
      ctx.addIssue({
        code: "custom",
        message: "stdio 传输不支持 OAuth，请改用环境变量传入凭据。",
        path: ["auth"],
      });
    }
  });

export const mcpFileSchema = z
  .object({
    mcpServers: z.record(
      z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/, "服务器名称格式无效"),
      mcpServerConfigSchema,
    ),
  })
  .strict()
  .passthrough();

export const mcpServerInputSchema = z
  .object({
    name: z
      .string()
      .regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/, "服务器名称格式无效"),
    enabled: z.boolean(),
    transport: mcpTransportSchema,
    command: z.string().max(500).optional(),
    argsText: z.string().max(4000).optional(),
    url: z.string().max(2000).optional(),
    envText: z.string().max(20000).optional(),
    headersText: z.string().max(20000).optional(),
    /** KEY=value lines; empty value means keep existing secret. */
    secretEnvText: z.string().max(20000).optional(),
    secretHeadersText: z.string().max(20000).optional(),
    /** 认证方式；缺省 "none"（原有行为）。 */
    authMode: z.enum(["none", "oauth"]).optional(),
  })
  .strict();

/** Narrow, non-secret input accepted by the Work function call. */
const mcpFunctionNameSchema = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/);
const mcpFunctionCommandSchema = z.string().trim().min(1).max(500);
const mcpFunctionArgsSchema = z.array(z.string().max(500)).max(50);
const mcpFunctionUrlSchema = z.string().url().max(2000);
// Function APIs require a root object. Transport-specific requirements are
// checked by the execution schema below, without a root anyOf on the wire.
export const mcpServerFunctionParameters = z.toJSONSchema(
  z
    .object({
      name: mcpFunctionNameSchema,
      transport: mcpTransportSchema,
      command: mcpFunctionCommandSchema.optional(),
      args: mcpFunctionArgsSchema.optional(),
      url: mcpFunctionUrlSchema.optional(),
    })
    .strict(),
);
export const mcpServerFunctionParamsSchema = z.discriminatedUnion("transport", [
  z
    .object({
      name: mcpFunctionNameSchema,
      transport: z.literal("stdio"),
      command: mcpFunctionCommandSchema,
      args: mcpFunctionArgsSchema.optional(),
    })
    .strict(),
  z
    .object({
      name: mcpFunctionNameSchema,
      transport: z.literal("streamable-http"),
      url: mcpFunctionUrlSchema,
    })
    .strict(),
]);
export type McpServerFunctionParams = z.infer<
  typeof mcpServerFunctionParamsSchema
>;

export const mcpOAuthStatusSchema = z
  .object({
    status: z.enum([
      "logged_out",
      "authorizing",
      "logged_in",
      "needs_reauth",
      "error",
    ]),
    /** 面向用户的说明；绝不包含令牌、授权码或上游响应。 */
    detail: z.string().max(300).optional(),
  })
  .strict();

export const mcpServerSnapshotSchema = z
  .object({
    name: z.string(),
    enabled: z.boolean(),
    transport: mcpTransportSchema,
    command: z.string().optional(),
    args: z.array(z.string()).optional(),
    url: z.string().optional(),
    env: z.record(z.string(), z.string()),
    headers: z.record(z.string(), z.string()),
    secretEnvKeys: z.array(z.string()),
    secretHeaderKeys: z.array(z.string()),
    auth: z.literal("oauth").optional(),
    oauth: mcpOAuthStatusSchema.optional(),
  })
  .strict();

export const mcpSnapshotSchema = z
  .object({
    revision: z.string(),
    servers: z.array(mcpServerSnapshotSchema),
    applyHint: z.string(),
  })
  .strict();

export const mcpProbeResultSchema = z.discriminatedUnion("ok", [
  z.strictObject({
    ok: z.literal(true),
    serverName: z.string().max(200).optional(),
    serverVersion: z.string().max(200).optional(),
    toolCount: z.number().int().nonnegative(),
    tools: z.array(z.string().max(200)).max(1000),
  }),
  z.strictObject({
    ok: z.literal(false),
    reason: z.enum([
      "cancelled", "timedOut", "commandNotFound", "accessDenied",
      "unreachable", "failed", "unavailable", "unsupportedAuth",
      "saveBeforeOAuth", "oauthRequired",
    ]),
  }),
]);

export type McpFile = z.infer<typeof mcpFileSchema>;
export type McpServerConfig = z.infer<typeof mcpServerConfigSchema>;
export type McpServerInput = z.infer<typeof mcpServerInputSchema>;
export type McpSnapshot = z.infer<typeof mcpSnapshotSchema>;
export type McpServerSnapshot = z.infer<typeof mcpServerSnapshotSchema>;
export type McpProbeResult = z.infer<typeof mcpProbeResultSchema>;
export type McpOAuthStatus = z.infer<typeof mcpOAuthStatusSchema>;
export type McpServerView = Readonly<
  Omit<
    McpServerSnapshot,
    "args" | "env" | "headers" | "secretEnvKeys" | "secretHeaderKeys" | "oauth"
  >
> & {
  readonly args?: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly headers: Readonly<Record<string, string>>;
  readonly secretEnvKeys: readonly string[];
  readonly secretHeaderKeys: readonly string[];
  readonly oauth?: Readonly<McpOAuthStatus>;
};
export type McpSnapshotView = Readonly<Omit<McpSnapshot, "servers">> & {
  readonly servers: readonly McpServerView[];
};

/**
 * MCP OAuth 凭据在本地加密凭据存储中的条目形态。
 * 以 providerId `mcp-oauth:<server>` 隔离保存，绝不进入 mcp.json。
 */
export const mcpOAuthCredentialSchema = z
  .object({
    type: z.literal("oauth"),
    /** 空字符串表示令牌尚未取得（例如授权重定向前保存的发现状态）。 */
    access: z.string(),
    /** 空字符串表示该服务器未返回刷新令牌。 */
    refresh: z.string(),
    /** 访问令牌过期时间（epoch 秒）；0 表示服务器未提供有效期。 */
    expires: z.number(),
    scope: z.string().optional(),
    issuer: z.string().optional(),
    serverUrl: z.string().optional(),
    clientInfo: z.record(z.string(), z.unknown()).optional(),
    codeVerifier: z.string().optional(),
    discovery: z.record(z.string(), z.unknown()).optional(),
    authStatus: z.enum(["ok", "needs_reauth", "error"]).optional(),
    statusDetail: z.string().max(300).optional(),
  })
  .strict();

export type McpOAuthCredential = z.infer<typeof mcpOAuthCredentialSchema>;

/** MCP OAuth 凭据在凭据存储中的 providerId 前缀；按服务器名隔离。 */
export const MCP_OAUTH_CREDENTIAL_PREFIX = "mcp-oauth:";

/** MCP OAuth 凭据在凭据存储中的 providerId；按服务器名隔离。 */
export function mcpOAuthCredentialId(server: string) {
  return `${MCP_OAUTH_CREDENTIAL_PREFIX}${server}`;
}

/** 状态文件的持久化形态（同样不含任何机密）。 */
export const mcpOAuthStatusFileSchema = z
  .object({
    servers: z.record(
      z.string(),
      z
        .object({
          status: mcpOAuthStatusSchema.shape.status,
          detail: z.string().max(300).optional(),
          previous: mcpOAuthStatusSchema.shape.status.optional(),
          updatedAt: z.string(),
        })
        .strict(),
    ),
  })
  .strict();

export type McpOAuthStatusFile = z.infer<typeof mcpOAuthStatusFileSchema>;

/** 快照可见的 OAuth 状态视图（authorizing 收敛为 previous）。 */
export interface McpOAuthStatusView {
  statuses(): Record<string, McpOAuthStatus>;
  resolveAccessToken(serverName: string): Promise<string | null>;
  forgetServer(serverName: string): Promise<void>;
  /**
   * Monotonic counter bumped whenever stored OAuth tokens/registrations
   * change. Runtimes compare it to decide whether their captured bearer
   * headers are stale and must be re-created.
   */
  mcpAuthEpoch(): number;
}

export const MCP_PROXY_TOOL = "mcp";
export const MCP_APPLY_HINT = "将在下次运行 Work 时生效";

/** 供运行时与探活使用：OAuth 服务器忽略手填的 Authorization。 */
export function stripAuthorizationHeaders<T extends Record<string, unknown>>(
  headers: T | undefined,
): T | undefined {
  if (!headers) return headers;
  const out = Object.fromEntries(
    Object.entries(headers).filter(
      ([key]) => key.toLowerCase() !== "authorization",
    ),
  );
  return (Object.keys(out).length ? out : undefined) as T | undefined;
}

export function mcpSecretId(
  server: string,
  kind: "env" | "header",
  key: string,
) {
  return `mcp:${server}:${kind}:${key}`;
}
