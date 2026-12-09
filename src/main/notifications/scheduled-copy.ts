import { plainPreview } from "./policy";

/** Body text for scheduled-run system notices; the run outcome selects the copy. */
export function scheduledRunBody(input: {
  kind: string;
  language: string;
  autoPaused: boolean | undefined;
  preview: string | undefined;
  showPreview: boolean;
  fallback: string;
}): string {
  const { kind, language, autoPaused, preview, showPreview, fallback } = input;
  if (kind === "completed")
    return (showPreview && preview ? plainPreview(preview) : "") ||
      (language === "zh-CN" ? "定时任务执行完成。" : "Scheduled task completed.");
  if (kind === "failed")
    return autoPaused
      ? language === "zh-CN"
        ? "定时任务连续失败，已自动暂停，请处理后恢复。"
        : "Scheduled task paused after repeated failures; resume it after resolving the issue."
      : language === "zh-CN"
        ? "定时任务执行失败。"
        : "Scheduled task failed.";
  return fallback;
}
