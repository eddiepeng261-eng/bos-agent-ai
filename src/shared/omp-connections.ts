import { z } from "zod";
import { AUTH_APIS } from "./auth-types.js";
import { modelTokenLimitsSchema } from "./model-token-limits.js";

export const ompProviderSchema = z.enum(["openai", "anthropic", "google", "openrouter"]);
export type OmpProvider = z.infer<typeof ompProviderSchema>;

const ompCustomProviderIdPattern = /^bosagent-custom-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ompModelIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/;

export const ompCustomProviderIdSchema = z.string().regex(ompCustomProviderIdPattern);
export type OmpCustomProviderId = z.infer<typeof ompCustomProviderIdSchema>;
export const BOS_OFFICIAL_PROVIDER = "bos-official";
export const ompProviderIdSchema = z.union([
  ompProviderSchema,
  z.literal("openai-codex"),
  z.literal("xai-oauth"),
  z.literal(BOS_OFFICIAL_PROVIDER),
  ompCustomProviderIdSchema,
]);
export type OmpProviderId = z.infer<typeof ompProviderIdSchema>;
export const ompModelIdSchema = z.string().min(1).max(200).regex(ompModelIdPattern);
export const ompCatalogModelSchema = z.object({
  id: ompModelIdSchema,
  name: z.string().trim().min(1).max(200).regex(/^[^\u0000-\u001F\u007F]+$/),
  tokenLimits: modelTokenLimitsSchema.optional(),
}).strict();
export type OmpCatalogModel = z.infer<typeof ompCatalogModelSchema>;
export const ompCustomConnectionLabelSchema = z.string().trim().min(1).max(80).regex(/^[^\u0000-\u001F\u007F]+$/);
export const ompCustomBaseUrlSchema = z.string().trim().min(1).max(2048);
export const ompCustomConnectionSchema = z.object({
  providerId: ompCustomProviderIdSchema,
  label: ompCustomConnectionLabelSchema,
  baseUrl: ompCustomBaseUrlSchema,
  api: z.enum(AUTH_APIS),
  models: z.array(ompCatalogModelSchema).min(1).max(500),
  /** Discovered image-generator rows for the composer picker. */
  imageModels: z.array(ompCatalogModelSchema).max(500).optional(),
  /** Selected image role for this connection; chosen in the session composer. */
  imageModel: ompCatalogModelSchema.optional(),
}).strict();
export type OmpCustomConnection = z.infer<typeof ompCustomConnectionSchema>;
export const ompCustomConnectionStatusSchema = ompCustomConnectionSchema.extend({ configured: z.boolean() }).strict();
export type OmpCustomConnectionStatus = z.infer<typeof ompCustomConnectionStatusSchema>;
export const ompCustomConnectionListReplySchema = z.array(ompCustomConnectionStatusSchema);
export const ompCustomConnectionDeleteReplySchema = z.object({ removed: z.literal(true) }).strict();
export type OmpCustomConnectionDeleteReply = z.infer<typeof ompCustomConnectionDeleteReplySchema>;
export const ompCustomConnectionCreateRequestSchema = z.object({
  label: ompCustomConnectionLabelSchema,
  baseUrl: ompCustomBaseUrlSchema,
}).strict();
export type OmpCustomConnectionCreateRequest = z.infer<typeof ompCustomConnectionCreateRequestSchema>;
export const ompCustomConnectionProviderRequestSchema = z.object({ providerId: ompCustomProviderIdSchema }).strict();
export type OmpCustomConnectionProviderRequest = z.infer<typeof ompCustomConnectionProviderRequestSchema>;
export const ompCustomConnectionReplaceRequestSchema = z.object({
  providerId: ompCustomProviderIdSchema,
  baseUrl: ompCustomBaseUrlSchema,
}).strict();
export type OmpCustomConnectionReplaceRequest = z.infer<typeof ompCustomConnectionReplaceRequestSchema>;
export const ompCustomConnectionRenameRequestSchema = z.object({
  providerId: ompCustomProviderIdSchema,
  label: ompCustomConnectionLabelSchema,
}).strict();
export type OmpCustomConnectionRenameRequest = z.infer<typeof ompCustomConnectionRenameRequestSchema>;

export const ompModelSelectionSchema = z.object({
  provider: ompProviderIdSchema,
  modelId: ompModelIdSchema,
}).strict();
export type OmpModelSelection = z.infer<typeof ompModelSelectionSchema>;

// Session history can outlive the version that knew how to run its provider.
export const ompSavedModelSelectionSchema = ompModelSelectionSchema.extend({
  provider: z.string().min(1).max(120).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/),
});
export type OmpSavedModelSelection = z.infer<typeof ompSavedModelSelectionSchema>;
export const ompProviderRequestSchema = z.object({ provider: ompProviderSchema }).strict();
export const ompConnectionStatusSchema = z.object({
  providers: z.array(z.object({ provider: ompProviderSchema, label: z.string(), configured: z.boolean() }).strict()),
}).strict();
export type OmpConnectionStatus = z.infer<typeof ompConnectionStatusSchema>;
