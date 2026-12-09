import { z } from "zod";
import { deviceAuthorizationTargetSchema } from "./device-authorization-notification";

export const DEFAULT_NOTIFICATION_PREFERENCES = {
  enabled: true,
  sound: false,
  preview: true,
  details: true,
};
export const MAX_NOTICE_BODY = 240;
export const WAITING_DELAY_MS = 500,
  MAX_UNREAD = 500,
  MAX_FINISHED_IDENTITIES = 500,
  MAX_NATIVE_NOTICES = 256;
const id = z.string().uuid();
export const notificationPreferencesSchema = z
  .object({ enabled: z.boolean(), sound: z.boolean(), preview: z.boolean(), details: z.boolean() })
  .strict();
export const notificationPolicySchema = z.enum([
  "all",
  "failuresOnly",
  "onChange",
  "off",
]);
export type ScheduledNotificationPolicy = z.infer<
  typeof notificationPolicySchema
>;
export const notificationTargetSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("session"),
      sessionId: id,
      generation: z.number().int().nonnegative(),
      runId: id,
      requestId: id.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("scheduledRun"),
      taskId: id,
      runId: id,
      sessionId: id.nullable(),
    })
    .strict(),
]);
export const notificationActivationSchema = z
  .object({
    id,
    destination: z.union([
      notificationTargetSchema,
      deviceAuthorizationTargetSchema,
      z.object({ kind: z.literal("notificationSettings") }).strict(),
    ]),
  })
  .strict();
export const notificationUnreadSchema = z
  .object({
    id,
    target: notificationTargetSchema,
    kind: z.enum(["completed", "failed", "interrupted"]),
    occurredAt: z.string().datetime(),
    /** Which policy produced this entry, and whether the result had changed. */
    policy: notificationPolicySchema.nullable().optional(),
    changed: z.boolean().nullable().optional(),
  })
  .strict();
export const notificationWaitingSchema = z
  .object({
    target: notificationTargetSchema.options[0],
    requestIds: z.array(id).max(500),
  })
  .strict();
export const notificationPresenceSchema = z
  .object({
    ready: z.boolean(),
    page: z.enum([
      "workspace",
      "scheduled",
      "settings",
      "onboarding",
      "mobileBinding",
    ]),
    visible: z.boolean(),
    sessionId: id.nullable(),
    scheduledRun: z.object({ taskId: id, runId: id }).strict().nullable(),
  })
  .strict()
  .refine(
    (p) =>
      (p.page === "workspace" || p.sessionId === null) &&
      (p.page === "scheduled" || p.scheduledRun === null),
    "Target does not match page",
  );
export const notificationSnapshotSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    preferences: notificationPreferencesSchema,
    unread: z.array(notificationUnreadSchema).max(MAX_UNREAD),
    waiting: z.array(notificationWaitingSchema),
    support: z.enum(["supported", "unsupported", "unavailable"]),
    lastError: z
      .enum(["store_corrupt", "store_failed", "send_failed"])
      .nullable(),
    pendingActivation: notificationActivationSchema.nullable(),
  })
  .strict();
export const notificationCommandSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("snapshot") }).strict(),
  z
    .object({
      action: z.literal("setPreferences"),
      preferences: notificationPreferencesSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal("setPresence"),
      presence: notificationPresenceSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal("markSeen"),
      entryIds: z.array(id).max(MAX_UNREAD),
    })
    .strict(),
  z.object({ action: z.literal("test") }).strict(),
  z.object({ action: z.literal("ackActivation"), activationId: id }).strict(),
]);
export const notificationResultSchema = z
  .object({
    snapshot: notificationSnapshotSchema,
    operation: z
      .object({ status: z.enum(["submitted", "unsupported", "failed"]) })
      .strict()
      .optional(),
  })
  .strict();
export const notificationStoredStateSchema = z
  .object({
    version: z.literal(1),
    // A legacy opt-in for results does not authorize exposing requests/errors.
    preferences: notificationPreferencesSchema.extend({ details: z.boolean().default(false) }),
    unread: z.array(notificationUnreadSchema).max(MAX_UNREAD),
  })
  .strict();
export type NotificationPreferences = z.infer<
  typeof notificationPreferencesSchema
>;
export type NotificationTarget = z.infer<typeof notificationTargetSchema>;
export type NotificationActivation = z.infer<
  typeof notificationActivationSchema
>;
export type NotificationUnread = z.infer<typeof notificationUnreadSchema>;
export type NotificationWaiting = z.infer<typeof notificationWaitingSchema>;
export type NotificationPresence = z.infer<typeof notificationPresenceSchema>;
export type NotificationSnapshot = z.infer<typeof notificationSnapshotSchema>;
export type NotificationCommand = z.infer<typeof notificationCommandSchema>;
export type NotificationResult = z.infer<typeof notificationResultSchema>;
export type NotificationStoredState = z.infer<
  typeof notificationStoredStateSchema
>;
export type NotificationWindowState = {
  focused: boolean;
  visible: boolean;
  minimized: boolean;
};
export const emptyNotificationPresence = (): NotificationPresence => ({
  ready: false,
  page: "workspace",
  visible: false,
  sessionId: null,
  scheduledRun: null,
});
export const emptyNotificationSnapshot = (): NotificationSnapshot => ({
  revision: 0,
  preferences: { ...DEFAULT_NOTIFICATION_PREFERENCES },
  unread: [],
  waiting: [],
  support: "unavailable",
  lastError: null,
  pendingActivation: null,
});
