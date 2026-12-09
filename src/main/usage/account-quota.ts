import { z } from "zod";
import type { AuthSnapshot } from "../../shared/auth-types";
import {
  accountQuotaSnapshotSchema,
  type AccountQuota,
  type AccountQuotaLimit,
  type AccountQuotaRequest,
  type AccountQuotaSnapshot,
} from "../../shared/account-quota";

type Provider = AccountQuotaRequest[number]["providerId"];
export interface AccountQuotaSource {
  snapshot(): Promise<AuthSnapshot>;
  readQuota(provider: Provider): Promise<unknown>;
}
const numeric = z.number().finite().nonnegative().optional();
const reportSchema = z.object({
  provider: z.string(),
  fetchedAt: z.number().finite().nonnegative(),
  metadata: z.object({ planType: z.string().optional() }).optional(),
  limits: z
    .array(
      z.object({
        id: z.string().max(240),
        label: z.string().max(160),
        scope: z.object({ sharedGroup: z.string().optional() }).optional(),
        window: z
          .object({
            id: z.string().max(80),
            durationMs: numeric,
            resetsAt: numeric,
            resetLabel: z.string().optional(),
          })
          .optional(),
        amount: z.object({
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
          used: numeric,
          limit: numeric,
          remaining: numeric,
          usedFraction: numeric,
          remainingFraction: numeric,
        }),
        status: z.enum(["ok", "warning", "exhausted", "unknown"]).optional(),
      }),
    )
    .max(100),
});
const replySchema = z.object({
  status: z.number(),
  body: z.object({ reports: z.array(z.unknown()).max(10) }),
});
const plans: Record<string, string> = {
  free: "Free",
  plus: "Plus",
  pro: "Pro",
  team: "Team",
  business: "Business",
  enterprise: "Enterprise",
  max: "Max",
  ultra: "Ultra",
};

function project(
  raw: unknown,
  request: AccountQuotaRequest[number],
): AccountQuota {
  const reply = replySchema.parse(raw);
  if (reply.status !== 200) throw new Error("Account quota read failed");
  const reports = reply.body.reports
    .map((row) => reportSchema.parse(row))
    .filter((row) => row.provider === request.providerId);
  const limits = new Map<string, AccountQuotaLimit>();
  for (const report of reports)
    for (const row of report.limits) {
      const a = row.amount;
      const fraction =
        a.usedFraction ??
        (a.used !== undefined && a.limit !== undefined && a.limit > 0
          ? a.used / a.limit
          : a.unit === "percent" && a.used !== undefined
            ? a.used / 100
            : a.remainingFraction !== undefined
              ? Math.max(0, 1 - a.remainingFraction)
              : undefined);
      const key = row.scope?.sharedGroup
        ? `${row.scope.sharedGroup}:${row.window?.id ?? row.id}`
        : row.id;
      if (limits.has(key)) continue;
      limits.set(key, {
        id: row.id,
        label: row.label,
        windowId: row.window?.id,
        durationMs: row.window?.durationMs,
        resetsAt: row.window?.resetsAt,
        resetKind:
          row.window?.resetLabel && row.window.resetLabel !== "resets"
            ? "regenerate"
            : "reset",
        usedPercent:
          fraction === undefined ? undefined : Math.round(fraction * 1000) / 10,
        used: a.used,
        limit: a.limit,
        remaining: a.remaining,
        unit: a.unit,
        status: row.status ?? "unknown",
      });
    }
  return {
    ...request,
    status: limits.size ? "ready" : "unavailable",
    fetchedAt: reports.length
      ? Math.min(...reports.map((row) => row.fetchedAt))
      : undefined,
    plan: plans[reports[0]?.metadata?.planType?.toLowerCase() ?? ""],
    limits: [...limits.values()].slice(0, 50),
  };
}

/** Main returns bounded display facts, never broker metadata, tokens or raw errors. */
export async function readAccountQuotas(
  request: AccountQuotaRequest,
  source: AccountQuotaSource,
): Promise<AccountQuotaSnapshot> {
  async function assertCurrent() {
    const auth = await source.snapshot();
    if (
      request.some(
        (row) =>
          !auth.providers.some(
            (provider) =>
              provider.providerId === row.providerId &&
              provider.quotaIdentity === row.identity &&
              provider.status === "configured" &&
              provider.credentialType === "oauth",
          ),
      )
    )
      throw new Error("Account authorization changed");
  }
  await assertCurrent();
  const accounts = await Promise.all(
    request.map(async (row) => {
      try {
        return project(await source.readQuota(row.providerId), row);
      } catch {
        return { ...row, status: "error" as const, limits: [] };
      }
    }),
  );
  await assertCurrent();
  return accountQuotaSnapshotSchema.parse({ accounts });
}
