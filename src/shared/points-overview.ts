import { z } from "zod";

export const POINTS_ACCOUNT_CHANNEL = "bosagent:points-account";
export const pointsAccountScope = z.object({
  pcDeviceId: z.string().max(200).nullable(),
  pcBindingId: z.string().max(200).nullable(),
}).strict().readonly();
export type PointsAccountScope = z.infer<typeof pointsAccountScope>;

const amount = z.string().max(64).regex(/^\d+(?:\.\d+)?$/);
const fixedPointsAmount = z.string().max(64).regex(/^\d+\.\d{2}$/);
const count = z.string().max(40).regex(/^\d+$/);
const time = z.iso.datetime({ offset: true });
const businessDate = z.iso.date();
const requestedPage = z.number().int().min(1).max(100_000);
const base = { scope: pointsAccountScope };
export const pointsAccountRequest = z.discriminatedUnion("action", [
  z.object({ ...base, action: z.literal("overview") }).strict(),
  z.object({ ...base, action: z.literal("policy") }).strict(),
  z.object({ ...base, action: z.literal("invite_code") }).strict(),
  z.object({ ...base, action: z.literal("checkin") }).strict(),
  z.object({
    ...base, action: z.literal("checkins"), from_date: businessDate, to_date: businessDate,
  }).strict().refine(({ from_date, to_date }) => from_date <= to_date),
  z.object({ ...base, action: z.literal("referrals"), page: requestedPage }).strict(),
  z.object({ ...base, action: z.literal("referrals_summary") }).strict(),
  z.object({
    ...base, action: z.literal("rewards"), page: requestedPage,
    type: z.union([z.literal(2), z.literal(3)]).optional(),
    status: z.union([z.literal(3), z.literal(6)]).optional(),
  }).strict(),
  z.object({ ...base, action: z.literal("expired_points"), page: requestedPage }).strict(),
  z.object({ ...base, action: z.literal("usage"), cursor: z.string().min(1).max(4096).optional() }).strict(),
]);
export type PointsAccountRequest = z.infer<typeof pointsAccountRequest>;

const reward = z.object({
  id: z.string().max(200),
  type: z.number().int(),
  status: z.number().int(),
  amount,
  issued_at: time,
  expires_at: time.nullable(),
}).readonly();
const paginated = {
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  size: z.number().int().positive(),
};
const balance = z.object({
  points: amount.nullable(),
  reserved_points: amount.nullable(),
  expiring_points: amount.nullable().optional(),
  expiring_at: time.nullish(),
  freshness: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  as_of: time.nullish(),
  expiring_grants: z.array(z.object({ available: amount, expires_at: time }).readonly()).max(500).readonly().optional(),
  windows: z.array(z.object({
    window_seconds: count,
    limit: count,
    remaining: count,
    reset_at: time.nullish(),
    retry_at: time.nullish(),
    awaiting_settlement: z.boolean(),
  }).readonly()).max(20).readonly(),
}).readonly();

const requiredPolicyTypes = [1, 2, 3] as const;
const displayedPolicyTypes = [...requiredPolicyTypes, 5] as const;
const policyRule = z.object({
  type: z.literal(displayedPolicyTypes),
  enabled: z.boolean(),
  amount: fixedPointsAmount,
  validity_days: z.union([z.literal(-1), z.number().int().min(1).max(3650)]),
}).readonly();
export type PointsPolicyRule = z.infer<typeof policyRule>;

const policyTypeField = z.object({ type: z.number().int() });
const policyRules = z.preprocess(raw => {
  if (!Array.isArray(raw)) return raw;
  return raw.filter((rule: unknown) => {
    const parsed = policyTypeField.safeParse(rule);
    return !parsed.success || displayedPolicyTypes.some(type => type === parsed.data.type);
  });
}, z.array(policyRule).refine(rules => {
  const types = new Set(rules.map(rule => rule.type));
  return types.size === rules.length && requiredPolicyTypes.every(type => types.has(type));
}).readonly());

export const pointsAccountResult = z.discriminatedUnion("action", [
  z.object({ action: z.literal("overview"), data: z.object({
    state: z.object({
      first_bind_eligible: z.boolean(),
      can_checkin: z.boolean(),
      checked_in_today: z.boolean(),
    }).readonly(),
    balance,
    total_granted_points: amount.nullish(),
    referral: z.object({ code: z.string().max(80), confirmed_at: time }).readonly().nullish(),
  }).readonly() }).readonly(),
  z.object({ action: z.literal("policy"), data: z.object({
    revision: z.string().min(1).max(64),
    rules: policyRules,
  }).readonly() }).readonly(),
  z.object({ action: z.literal("invite_code"), data: z.object({ code: z.string().min(1).max(80) }).readonly() }).readonly(),
  z.object({ action: z.literal("checkin"), data: z.object({ event: reward }).readonly() }).readonly(),
  z.object({ action: z.literal("checkins"), data: z.object({
    ...paginated,
    items: z.array(z.object({
      business_date: businessDate,
      event: reward.nullish(),
      created_at: time,
    }).readonly()).max(20).readonly(),
  }).readonly() }).readonly(),
  z.object({ action: z.literal("referrals"), data: z.object({
    ...paginated,
    items: z.array(z.object({
      invitee_user_id: z.string().min(1).max(200),
      code: z.string().min(1).max(80),
      confirmed_at: time,
      invitee_bound: z.boolean(),
      invitee_bound_at: time.nullish(),
    }).readonly()).max(20).readonly(),
  }).readonly() }).readonly(),
  z.object({ action: z.literal("referrals_summary"), data: z.object({
    invited_count: z.number().int().nonnegative(),
    granted_count: z.number().int().nonnegative(),
    pending_count: z.number().int().nonnegative(),
    total_granted_points: fixedPointsAmount,
  }).readonly() }).readonly(),
  z.object({ action: z.literal("rewards"), data: z.object({
    ...paginated,
    items: z.array(reward).max(20).readonly(),
  }).readonly() }).readonly(),
  z.object({ action: z.literal("expired_points"), data: z.object({
    ...paginated,
    total_expired_points: fixedPointsAmount,
    items: z.array(z.object({
      grant_id: z.string().min(1).max(200),
      expired_points: fixedPointsAmount,
      credited_at: time,
      expires_at: time,
    }).readonly()).max(20).readonly(),
  }).readonly() }).readonly(),
  z.object({ action: z.literal("usage"), data: z.object({
    items: z.array(z.object({
      request_id: z.string().max(200),
      model: z.string().max(200),
      state: z.number().int(),
      pending: z.boolean(),
      charged_points: amount.nullish(),
      admitted_at: time,
      total_tokens: count,
    }).readonly()).max(20).readonly(),
    next_cursor: z.string().max(4096).nullish(),
  }).readonly() }).readonly(),
]);
export type PointsAccountResult = z.infer<typeof pointsAccountResult>;
export type PointsAction = PointsAccountRequest["action"];
