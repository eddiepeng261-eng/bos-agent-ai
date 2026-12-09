import { randomUUID } from "node:crypto";
import { MAX_NOTICE_BODY } from "../../shared/notifications";
import type {
  NotificationPreferences,
  NotificationWindowState,
  NotificationPresence,
  NotificationTarget,
  NotificationUnread,
  ScheduledNotificationPolicy,
} from "../../shared/notifications";

export function windowIsForeground(window: NotificationWindowState): boolean {
  return window.focused && window.visible && !window.minimized;
}
export function foregroundSession(
  presence: NotificationPresence,
  window: NotificationWindowState,
): string | null {
  return presence.ready && presence.visible && presence.page === "workspace" &&
    windowIsForeground(window) ? presence.sessionId : null;
}
export function shouldSendSystemNotice(
  preferences: NotificationPreferences,
  window: NotificationWindowState,
): boolean {
  return preferences.enabled && !windowIsForeground(window);
}
export function isTargetVisible(
  target: NotificationTarget,
  presence: NotificationPresence,
  window: NotificationWindowState,
): boolean {
  if (target.kind === "session")
    return foregroundSession(presence, window) === target.sessionId;
  if (!presence.ready || !presence.visible || !windowIsForeground(window))
    return false;
  return presence.page === "scheduled" &&
    presence.scheduledRun?.taskId === target.taskId &&
    presence.scheduledRun.runId === target.runId;
}
export function plainPreview(value: string, maxCharacters = MAX_NOTICE_BODY): string {
  return [
    ...value
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/<[^>]*>/g, "")
      .replace(/[`*_#>]/g, "")
      .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  ]
    .slice(0, maxCharacters)
    .join("");
}
/**
 * Whether one finished run deserves a system notice. `changed` only matters for
 * `onChange`: a success that observed the same thing again stays silent, while a
 * failure always speaks up (PRD C1).
 */
export function shouldNotifyRun(
  policy: ScheduledNotificationPolicy,
  kind: "completed" | "failed" | "interrupted",
  changed: boolean,
): boolean {
  if (policy === "off") return false;
  if (policy === "all") return true;
  if (kind !== "completed") return true;
  return policy === "onChange" && changed;
}
/** One unread entry, carrying which policy decided it and whether it changed. */
export function unreadEntry(
  target: NotificationTarget,
  kind: NotificationUnread["kind"],
  occurredAt: string,
  commit?: { policy: ScheduledNotificationPolicy; changed?: boolean },
): NotificationUnread {
  return {
    id: randomUUID(),
    target,
    kind,
    occurredAt,
    policy: commit?.policy ?? null,
    changed: commit?.changed ?? null,
  };
}
export type WaitingNoticeKind = "waiting" | "approval" | "question";
export function noticeCopy(
  kind: WaitingNoticeKind | "completed" | "failed" | "interrupted",
  name: string,
  locale: "zh-CN" | "en-US",
  preview?: string,
): { title: string; body: string } {
  const copy =
    locale === "zh-CN"
      ? {
          waiting: "会话需要你处理授权或问题，点击查看。",
          approval: "会话需要你授权，点击查看并处理。",
          question: "会话有问题需要你回答，点击查看。",
          completed: "本轮已结束。",
          failed: "本轮未能完成。",
          interrupted: "执行已中断。",
        }
      : {
          waiting: "Review the pending authorization or question to continue.",
          approval: "Your authorization is needed. Click to review.",
          question: "A question needs your answer. Click to respond.",
          completed: "This run has ended.",
          failed: "This run could not finish.",
          interrupted: "The run was interrupted.",
        };
  const answer = kind === "completed" && preview ? plainPreview(preview) : "";
  const body = answer || copy[kind];
  const status = locale === "zh-CN"
    ? { waiting: "等待处理", approval: "需要授权", question: "等待回答", failed: "执行失败", interrupted: "执行中断", completed: "" }
    : { waiting: "Action needed", approval: "Approval required", question: "Reply needed", failed: "Failed", interrupted: "Interrupted", completed: "" };
  const title = plainPreview(name, 40) || (locale === "zh-CN" ? "会话" : "Session");
  return {
    title: title + (status[kind] ? ` · ${status[kind]}` : ""),
    body: [...body].slice(0, MAX_NOTICE_BODY).join(""),
  };
}
