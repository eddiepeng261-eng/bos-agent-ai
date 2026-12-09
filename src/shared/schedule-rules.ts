import { z } from "zod";

export type ScheduledField =
  | "name"
  | "prompt"
  | "project"
  | "schedule"
  | "mode"
  | "endsAt"
  | "stopCondition";
export type ScheduledErrorCode =
  | "validation_failed"
  | "project_unavailable"
  | "task_running"
  | "task_limit"
  | "run_unavailable"
  | "delete_expired"
  | "storage_failed"
  | "permission_denied"
  | "request_conflict"
  | "request_cancelled"
  | "not_found"
  | "operation_failed";
export type ScheduledError = {
  code: ScheduledErrorCode;
  fields: Partial<Record<ScheduledField, string>>;
};
export type ScheduledPreview = {
  nextRunAt: string | null;
  error: ScheduledError | null;
};

const localTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const timeZone = z.string().min(1).max(100).refine(isTimeZone);
export const scheduleRuleSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("once"), at: z.string().datetime() }).strict(),
  z
    .object({
      type: z.literal("interval"),
      everyMinutes: z.number().int().min(1),
    })
    .strict(),
  z.object({ type: z.literal("daily"), localTime, timeZone }).strict(),
  z
    .object({
      type: z.literal("weekly"),
      weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7),
      localTime,
      timeZone,
    })
    .strict(),
  z
    .object({
      type: z.literal("monthly"),
      dayOfMonth: z.number().int().min(1).max(31),
      localTime,
      timeZone,
    })
    .strict(),
]);
export type ScheduleRule = z.infer<typeof scheduleRuleSchema>;

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(zone: string) {
  let value = formatters.get(zone);
  if (!value) {
    value = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    // Bound the cache even when callers preview many valid aliases.
    if (formatters.size >= 128)
      formatters.delete(formatters.keys().next().value!);
    formatters.set(zone, value);
  }
  return value;
}
function isTimeZone(zone: string) {
  try {
    formatter(zone);
    return true;
  } catch {
    return false;
  }
}
function civil(ms: number, zone: string) {
  const parts = formatter(zone).formatToParts(ms);
  const get = (type: string) =>
    Number(parts.find((part) => part.type === type)!.value);
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour"),
    minute: get("minute"),
  };
}
function civilMs(value: ReturnType<typeof civil>) {
  return Date.UTC(
    value.year,
    value.month - 1,
    value.day,
    value.hour,
    value.minute,
  );
}

/** First occurrence of a civil time; a repeated DST time is never admitted twice. */
function firstCivilOccurrence(target: number, zone: string): number | null {
  const offsets = new Set<number>();
  for (const hours of [-48, -24, 0, 24, 48]) {
    const sample = target + hours * 3_600_000;
    offsets.add(civilMs(civil(sample, zone)) - sample);
  }
  const matches = [...offsets]
    .map((offset) => target - offset)
    .filter((candidate) => civilMs(civil(candidate, zone)) === target);
  return matches.length ? Math.min(...matches) : null;
}

export function nextScheduledRunAt(
  input: ScheduleRule,
  afterMs: number,
): string | null {
  const parsed = scheduleRuleSchema.safeParse(input);
  if (!parsed.success || !Number.isFinite(afterMs)) return null;
  const rule = parsed.data;
  if (rule.type === "once")
    return Date.parse(rule.at) > afterMs
      ? new Date(rule.at).toISOString()
      : null;
  if (rule.type === "interval") {
    const next = afterMs + rule.everyMinutes * 60_000;
    return Number.isFinite(new Date(next).getTime())
      ? new Date(next).toISOString()
      : null;
  }
  const start = civil(afterMs, rule.timeZone);
  const [hour, minute] = rule.localTime.split(":").map(Number);
  const firstDay = Date.UTC(start.year, start.month - 1, start.day);
  for (let days = 0; days < 400; days++) {
    const date = new Date(firstDay + days * 86_400_000);
    if (rule.type === "monthly" && date.getUTCDate() !== rule.dayOfMonth)
      continue;
    if (rule.type === "weekly" && !rule.weekdays.includes(date.getUTCDay()))
      continue;
    const target = Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth(),
      date.getUTCDate(),
      hour,
      minute,
    );
    const candidate = firstCivilOccurrence(target, rule.timeZone);
    if (candidate !== null && candidate > afterMs)
      return new Date(candidate).toISOString();
  }
  return null;
}

export function previewSchedule(
  input: unknown,
  nowMs: number,
): ScheduledPreview {
  const parsed = scheduleRuleSchema.safeParse(input);
  if (!parsed.success)
    return {
      nextRunAt: null,
      error: { code: "validation_failed", fields: { schedule: "invalid" } },
    };
  const nextRunAt = nextScheduledRunAt(parsed.data, nowMs);
  if (!nextRunAt)
    return {
      nextRunAt: null,
      error: {
        code: "validation_failed",
        fields: {
          schedule: parsed.data.type === "once" ? "past_time" : "invalid",
        },
      },
    };
  return { nextRunAt, error: null };
}

/** Next `count` occurrences in order. A one-off rule yields at most one. */
export function nextScheduledRuns(
  input: ScheduleRule,
  afterMs: number,
  count = 3,
): string[] {
  const parsed = scheduleRuleSchema.safeParse(input);
  if (!parsed.success || !Number.isFinite(afterMs) || count <= 0) return [];
  const runs: string[] = [];
  let cursor = afterMs;
  for (let index = 0; index < count; index++) {
    const next = nextScheduledRunAt(parsed.data, cursor);
    if (!next) break;
    runs.push(next);
    cursor = Date.parse(next);
  }
  return runs;
}

