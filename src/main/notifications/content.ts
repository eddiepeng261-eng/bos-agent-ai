import type {
  NotificationPreferences,
  NotificationUnread,
} from "../../shared/notifications";
import type { UiRequest } from "../../shared/agent";
import { MAX_NOTICE_BODY } from "../../shared/notifications";
import { noticeCopy, plainPreview, type WaitingNoticeKind } from "./policy";
import { requestNoticeBody, safeDetail } from "./request-copy";
import type { NoticeTarget } from "./native-delivery";
import { scheduledRunBody } from "./scheduled-copy";

export type NoticeContent = {
  preview?: string;
  name?: string;
  autoPaused?: boolean;
  errorCode?: string | null;
  request?: UiRequest;
  otherRequests?: number;
};

/** Only authoritative reason codes may become user-facing failure details. */
function failureBody(
  code: string | null | undefined,
  language: "zh-CN" | "en-US",
): string {
  const reasons: Record<string, [string, string]> = {
    process_failure: [
      "执行进程发生故障，本轮尚未完成。",
      "The execution process failed; this run did not finish.",
    ],
    run_timeout: [
      "执行超过时限，本次任务未完成。",
      "The run exceeded its time limit and did not finish.",
    ],
    empty_result: [
      "模型没有返回有效结果，本次任务未完成。",
      "The model returned no usable result; this run did not finish.",
    ],
    query_failed: [
      "定时查询失败，本轮未进行分析。",
      "The scheduled query failed before analysis.",
    ],
    app_restarted: [
      "应用已重启，上次执行被中断。",
      "The app restarted and interrupted the previous run.",
    ],
  };
  return code && reasons[code]
    ? reasons[code][language === "zh-CN" ? 0 : 1]
    : "";
}

/** Main-only formatting; no body is added to snapshots, persistence or activation. */
export function notificationContent(
  target: NoticeTarget,
  kind: WaitingNoticeKind | NotificationUnread["kind"],
  name: string,
  language: "zh-CN" | "en-US",
  preferences: NotificationPreferences,
  input: NoticeContent,
): { title: string; body: string } {
  const zh = language === "zh-CN";
  const copy = noticeCopy(
    kind,
    name ||
      (target.kind === "scheduledRun"
        ? zh
          ? "定时任务"
          : "Scheduled task"
        : ""),
    language,
    preferences.preview ? input.preview : undefined,
  );
  if (target.kind === "scheduledRun") {
    copy.body = scheduledRunBody({
      kind,
      language,
      autoPaused: input.autoPaused,
      preview: input.preview,
      showPreview: preferences.preview,
      fallback: copy.body,
    });
    if (input.autoPaused) {
      copy.title = `${plainPreview(name, 40) || (zh ? "定时任务" : "Scheduled task")} · ${zh ? "已暂停" : "Paused"}`;
      copy.body = zh
        ? "定时任务连续失败，已自动暂停，请处理后恢复。"
        : "Scheduled task paused after repeated failures; resume it after resolving the issue.";
    }
  }
  if (preferences.details) {
    if (input.request)
      copy.body =
        requestNoticeBody(input.request, input.otherRequests ?? 0, language) ||
        copy.body;
    if (kind === "failed" || kind === "interrupted") {
      const reason = failureBody(input.errorCode, language);
      if (reason)
        copy.body = input.autoPaused ? `${copy.body} ${reason}` : reason;
    }
  }
  if (target.kind === "deviceAuthorization") {
    copy.title = zh
      ? "手机连接 · 需要授权"
      : "Mobile connection · Approval required";
    const device = preferences.details ? safeDetail(name, 60) : "";
    copy.body = device
      ? zh
        ? `“${device}”申请连接这台电脑。`
        : `“${device}” is requesting access to this computer.`
      : zh
        ? "有新的移动端设备请求授权，点击查看。"
        : "A mobile device is requesting authorization. Click to review.";
  }
  copy.body = [...copy.body].slice(0, MAX_NOTICE_BODY).join("");
  return copy;
}
