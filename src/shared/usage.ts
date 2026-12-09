import { z } from "zod";

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const date = new Date(value);
    return (
      value >= "1970-01-01" &&
      value <= "2199-12-31" &&
      Number.isFinite(+date) &&
      date.toISOString().slice(0, 10) === value
    );
  });
const timeZone = z
  .string()
  .min(1)
  .max(100)
  .refine((value) => {
    try {
      new Intl.DateTimeFormat("en", { timeZone: value });
      return true;
    } catch {
      return false;
    }
  });
const scope = z
  .object({
    from: day,
    through: day,
    kind: z.enum(["all", "work", "chat"]),
    models: z
      .array(z.string().min(1).max(600))
      .max(1000)
      .transform((values) => [...new Set(values)].sort())
      .readonly(),
  })
  .strict()
  .refine(
    (value) =>
      value.from <= value.through &&
      Date.parse(value.through) - Date.parse(value.from) <= 3660 * 86_400_000,
  );
const snapshotId = z.string().uuid().optional();
const offset = z.number().int().min(0).max(1_000_000).default(0);

export const USAGE_CHANGED_CHANNEL = "bosagent:usage-changed";
export const USAGE_READ_CHANNEL = "bosagent:usage-read";
export const usageReadSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("snapshot"),
      timeZone,
      requestId: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      type: z.literal("overview"),
      timeZone,
      snapshotId,
      scope,
      by: z.enum(["session", "model", "diagnostics"]),
      trendGroup: z.enum(["day", "week", "year"]).default("day"),
      offset,
    })
    .strict(),
  z.object({ type: z.literal("activity"), timeZone, snapshotId }).strict(),
  z.object({ type: z.literal("models"), timeZone, snapshotId }).strict(),
  z
    .object({
      type: z.literal("session"),
      timeZone,
      snapshotId,
      scope,
      sessionId: z.string().uuid(),
      offset,
    })
    .strict(),
  z
    .object({
      type: z.literal("context"),
      timeZone,
      snapshotId,
      sessionId: z.string().uuid(),
      offset,
    })
    .strict(),
]);

export type UsageContextSample = Readonly<{
  sessionId: string;
  time: number;
  model: string;
  tokens: number;
  window: number;
}>;

export type UsageRead = z.infer<typeof usageReadSchema>;
export type UsageScope = z.infer<typeof scope>;
export type UsageSession = Readonly<{
  sessionId: string;
  kind: "work" | "chat";
  title: string;
}>;
export type UsageTotals = Readonly<{
  tokens: number;
  calls: number;
  known: number;
  sessions: number;
}>;
export type UsageRow = Readonly<{
  key: string;
  label: string;
  kind: string;
  tokens: number;
  calls: number;
  known: number;
  models: number;
  sessions: number;
  singleModel: string | null;
  latest: number;
  compactions: number;
  peak: number | null;
  peakModel: string | null;
}>;
export type UsageDay = Readonly<{
  day: string;
  tokens: number;
  unknown: number;
}>;
export type UsagePoint = Readonly<{
  day: string;
  model: string;
  tokens: number;
}>;
export type UsageOverview = Readonly<{
  totals: UsageTotals;
  rows: readonly UsageRow[];
  trend: readonly UsagePoint[];
  trendGroup: "day" | "week" | "year";
  context: Readonly<{
    sessions: number;
    high: number;
    compactions: number | null;
  }>;
  more: boolean;
  incomplete: boolean;
}>;
export type UsageCall = Readonly<{
  id: string;
  time: number;
  agent: string;
  model: string;
  total: number | null;
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
}>;
export type UsageDetail = Readonly<{
  title: string;
  totals: UsageTotals;
  calls: readonly UsageCall[];
  agents: readonly Readonly<{ agent: string; calls: number; tokens: number }>[];
  more: boolean;
  incomplete: boolean;
}>;
export type UsageResult =
  | Readonly<{ type: "snapshot"; id: string; updatedAt: number }>
  | Readonly<{ type: "models"; data: readonly string[] }>
  | Readonly<{ type: "overview"; data: UsageOverview }>
  | Readonly<{
      type: "activity";
      data: readonly UsageDay[];
      incomplete: boolean;
    }>
  | Readonly<{ type: "session"; data: UsageDetail }>
  | Readonly<{
      type: "context";
      data: readonly UsageContextSample[];
      more: boolean;
    }>;
