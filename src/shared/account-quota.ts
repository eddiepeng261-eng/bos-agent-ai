import { z } from "zod";

export const ACCOUNT_QUOTA_CHANNEL = "bosagent:account-quota-read";
export const quotaProviderSchema = z.enum([
  "openai-codex",
  "anthropic",
  "xai-oauth",
]);
export const accountQuotaRequestSchema = z
  .array(
    z
      .object({
        providerId: quotaProviderSchema,
        identity: z.string().min(1).max(120),
      })
      .strict()
      .readonly(),
  )
  .max(3)
  .refine(
    (rows) => new Set(rows.map((row) => row.providerId)).size === rows.length,
  )
  .readonly();
const value = z.number().finite().nonnegative();
export const accountQuotaLimitSchema = z
  .object({
    id: z.string().max(240),
    label: z.string().max(160),
    windowId: z.string().max(80).optional(),
    durationMs: value.optional(),
    resetsAt: value.optional(),
    resetKind: z.enum(["reset", "regenerate"]),
    usedPercent: value.optional(),
    used: value.optional(),
    limit: value.optional(),
    remaining: value.optional(),
    unit: z.enum([
      "percent",
      "tokens",
      "requests",
      "credits",
      "usd",
      "minutes",
      "bytes",
      "unknown",
    ]),
    status: z.enum(["ok", "warning", "exhausted", "unknown"]),
  })
  .strict()
  .readonly();
export const accountQuotaSnapshotSchema = z
  .object({
    accounts: z
      .array(
        z
          .object({
            providerId: quotaProviderSchema,
            identity: z.string().max(120),
            plan: z.string().max(80).optional(),
            fetchedAt: value.optional(),
            status: z.enum(["ready", "unavailable", "error"]),
            limits: z.array(accountQuotaLimitSchema).max(50).readonly(),
          })
          .strict()
          .readonly(),
      )
      .max(3)
      .readonly(),
  })
  .strict()
  .readonly();
export type AccountQuotaRequest = z.infer<typeof accountQuotaRequestSchema>;
export type AccountQuotaSnapshot = z.infer<typeof accountQuotaSnapshotSchema>;
export type AccountQuota = AccountQuotaSnapshot["accounts"][number];
export type AccountQuotaLimit = z.infer<typeof accountQuotaLimitSchema>;
