import { z } from "zod";
import { verificationNetworkSchema } from "./model-verification-diagnostics.js";
import { modelTokenLimitsSchema } from "./model-token-limits.js";
import { modelThinkingCapabilitySchema } from "./model-config.js";

export const AUTH_APIS = [
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
  "google-generative-ai",
] as const;

export const authStatusSchema = z.enum([
  "unconfigured",
  "logging_in",
  "configured",
  "needs_reauth",
  "cancelled",
  "failed",
  "unavailable",
]);

export const availableModelSchema = z
  .object({
    id: z.string().trim().min(1).max(200),
    name: z.string().trim().min(1).max(300),
    tokenLimits: modelTokenLimitsSchema.optional(),
    capabilities: modelThinkingCapabilitySchema.optional(),
  })
  .strict();

export const customProviderInputSchema = z
  .object({
    label: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .regex(/^[^\u0000-\u001F\u007F]+$/)
      .optional(),
    baseUrl: z.string().trim().min(1).max(2000),
    model: z.string().trim().min(1).max(200).optional(),
    models: z.array(availableModelSchema.omit({ capabilities: true })).max(500).optional(),
    /** Image-generator rows discovered with the chat catalog; not a form selection. */
    imageModels: z.array(availableModelSchema.omit({ capabilities: true })).max(500).optional(),
    apiKey: z.string().max(20000).optional(),
    api: z.enum(AUTH_APIS).optional(),
    providerId: z
      .string()
      .trim()
      .regex(/^[a-zA-Z0-9-]+$/, "providerId 只允许字母、数字和连字符。")
      .min(1)
      .max(80)
      .optional(),
  })
  .strict();

export const authProviderSchema = z
  .object({
    providerId: z.string(),
    name: z.string(),
    kind: z.enum(["oauth", "api_key"]),
    builtin: z.boolean(),
    custom: z.boolean(),
    status: authStatusSchema,
    credentialType: z.enum(["oauth", "api_key"]).optional(),
    quotaIdentity: z.string().max(120).optional(),
    baseUrl: z.string().optional(),
    api: z.string().optional(),
    modelsFetched: z.boolean(),
    models: z.array(availableModelSchema),
    imageModels: z
      .array(
        z.object({
          id: z.string(),
          name: z.string(),
        }),
      )
      .optional(),
    imageModel: z
      .object({
        id: z.string(),
        name: z.string(),
      })
      .optional(),
    message: z.string().optional(),
  })
  .strict();

export const authLoginSchema = z
  .object({
    providerId: z.string(),
    type: z.enum(["oauth", "api_key"]),
    status: authStatusSchema,
    message: z.string().optional(),
    authUrl: z.string().optional(),
    deviceCode: z
      .object({
        userCode: z.string(),
        verificationUri: z.string(),
        expiresInSeconds: z.number().optional(),
      })
      .optional(),
  })
  .strict();

export const authSnapshotSchema = z
  .object({
    providers: z.array(authProviderSchema),
    login: authLoginSchema.nullable(),
    error: z.string().nullable(),
    storageIssues: z.array(z.object({
      store: z.enum(["credential-store", "oauth-vault"]),
      providerId: z.string().optional(),
      code: z.enum(["secure_storage_unavailable", "secure_storage_access_failed"]),
    }).strict().readonly()).readonly().optional(),
    availableModels: z.array(availableModelSchema).optional(),
    publicModelCandidates: z.array(availableModelSchema).max(500).optional(),
    connectionResult: z
      .object({
        requestId: z.string().uuid(),
        status: z.enum(["connected", "failed", "cancelled"]),
        error: z
          .enum([
            "authorization",
            "invalid",
            "network",
            "timeout",
            "model",
            "capacity",
            "upstream",
            "reply",
            "save",
            "busy",
            "active_session",
            "cancelled",
          ])
          .optional(),
        model: z.string().optional(),
        detail: z.string().max(1100).optional(),
        // Which observed boundary failed. A timeout is not actionable without
        // it: a stalled connect needs network help, a stalled body does not.
        stage: verificationNetworkSchema.shape.stage.optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const authCommandSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list") }).strict(),
  z
    .object({
      action: z.literal("login"),
      providerId: z.string().min(1).max(120),
      type: z.enum(["oauth", "api_key"]),
      oauthMethod: z.enum(["browser", "device_code"]).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("logout"),
      providerId: z.string().min(1).max(120),
    })
    .strict(),
  z.object({ action: z.literal("cancel") }).strict(),
  z
    .object({
      action: z.literal("connectProvider"),
      requestId: z.string().uuid(),
      input: customProviderInputSchema
        .extend({
          apiKey: z.string().trim().max(8192).optional(),
          model: z.string().trim().min(1).max(200).optional(),
          api: z.enum(AUTH_APIS),
        })
        .refine((input) => Boolean(input.apiKey || input.providerId), {
          path: ["apiKey"],
          message: "An API Key is required for a new connection",
        }),
    })
    .strict(),
  z
    .object({
      action: z.literal("cancelConnection"),
      requestId: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      action: z.literal("saveCustomProvider"),
      input: customProviderInputSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal("fetchAvailableModels"),
      input: customProviderInputSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal("refreshProviderModels"),
      providerId: z.string().min(1).max(120),
    })
    .strict(),
  z
    .object({
      action: z.literal("deleteCustomProvider"),
      providerId: z.string().min(1).max(120),
    })
    .strict(),
]);

export function inferApi(baseUrl: string): (typeof AUTH_APIS)[number] {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    if (host.includes("anthropic")) return "anthropic-messages";
    if (
      host.includes("googleapis") ||
      host.includes("generativelanguage") ||
      host.includes("gemini")
    )
      return "google-generative-ai";
    if (host === "api.openai.com" || host.endsWith(".openai.com"))
      return "openai-responses";
  } catch {
    /* custom gateways default to the OpenAI-compatible protocol */
  }
  return "openai-completions";
}

export type AuthStatus = z.infer<typeof authStatusSchema>;
export type AuthApi = (typeof AUTH_APIS)[number];
export type CustomProviderInput = z.infer<typeof customProviderInputSchema>;
export type AvailableModel = z.infer<typeof availableModelSchema>;
export type ConnectionModelCatalog = {
  source: "endpoint" | "public";
  models: readonly AvailableModel[];
};
type ReadonlyAuth<T> = T extends readonly (infer Item)[] ? readonly ReadonlyAuth<Item>[]
  : T extends object ? { readonly [Key in keyof T]: ReadonlyAuth<T[Key]> } : T;
export type AuthProvider = ReadonlyAuth<z.infer<typeof authProviderSchema>>;
export type AuthLogin = ReadonlyAuth<z.infer<typeof authLoginSchema>>;
export type AuthSnapshot = ReadonlyAuth<z.infer<typeof authSnapshotSchema>>;
export type ConnectionErrorCode = NonNullable<
  NonNullable<AuthSnapshot["connectionResult"]>["error"]
>;
export type AuthCommand = z.infer<typeof authCommandSchema>;

export function emptyAuthSnapshot(): AuthSnapshot {
  return { providers: [], login: null, error: null };
}

function isStoredAuth(status: AuthStatus): boolean {
  return (
    status === "configured" ||
    status === "needs_reauth" ||
    status === "logging_in"
  );
}

/** Which connect card to show when reopening API 接入. */
export function preferredAuthMode(
  snapshot?: AuthSnapshot | null,
  currentProvider?: string,
): "oauth" | "api_key" {
  const providers = snapshot?.providers ?? [];
  const stored = providers.filter((item) => isStoredAuth(item.status));
  if (currentProvider) {
    const current = stored.find((item) => item.providerId === currentProvider);
    if (current) return current.kind;
  }
  const login = snapshot?.login;
  if (login && isStoredAuth(login.status)) return login.type;
  const hasApiKey = stored.some((item) => item.kind === "api_key");
  const hasOauth = stored.some((item) => item.kind === "oauth");
  if (hasApiKey && !hasOauth) return "api_key";
  return "oauth";
}
