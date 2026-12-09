import type { MessageBoxOptions } from "electron";
import type { SupportedLocale } from "../shared/locale";

export function quitDialogOptions(locale: SupportedLocale): MessageBoxOptions {
  const text = {
    "zh-CN": [
      "退出 BosAgent？",
      "本机正在执行的任务和聊天将被中断。",
      "取消",
      "退出",
    ],
    "en-US": [
      "Quit BosAgent?",
      "Tasks and chats running on this computer will be interrupted.",
      "Cancel",
      "Quit",
    ],
    "ja-JP": [
      "BosAgentを終了しますか？",
      "このコンピュータで実行中のタスクとチャットは中断されます。",
      "キャンセル",
      "終了",
    ],
  }[locale];
  return {
    type: "warning",
    message: text[0],
    detail: text[1],
    buttons: [text[2]!, text[3]!],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
}

/** Main owns this transient quit decision; task facts remain with the runtime. */
export function createQuitLifecycle(options: {
  hasActiveTasks(): boolean;
  confirm(): Promise<boolean>;
  shutdown(): Promise<void>;
  quit(): void;
}) {
  let isQuitting = false;
  let confirming = false;
  let shutdownComplete = false;
  function beginShutdown() {
    isQuitting = true;
    void options
      .shutdown()
      .catch(() => undefined)
      .finally(() => {
        // Avoid reentering the native quit callback that we just cancelled.
        shutdownComplete = true;
        setImmediate(options.quit);
      });
  }
  return {
    get isQuitting() {
      return isQuitting;
    },
    preparedQuit() {
      // UpdateService has already persisted drafts and shut down services.
      // Native updates close windows before before-quit, so mark this in advance.
      isQuitting = true;
      shutdownComplete = true;
    },
    closeWindow(
      event: { preventDefault(): void },
      hide: () => void,
      platform: NodeJS.Platform = process.platform,
    ): boolean {
      if (!isQuitting) {
        event.preventDefault();
        if (platform === "darwin") hide();
        else options.quit();
        return false;
      }
      return true;
    },
    beforeQuit(event: { preventDefault(): void }) {
      if (isQuitting) {
        if (!shutdownComplete) event.preventDefault();
        return;
      }
      event.preventDefault();
      if (confirming) return;
      if (!options.hasActiveTasks()) {
        beginShutdown();
        return;
      }
      confirming = true;
      void options
        .confirm()
        .then((confirmed) => {
          if (confirmed) beginShutdown();
        })
        .catch(() => {
          process.stderr.write("BOSAGENT_QUIT_CONFIRMATION_FAILED\n");
        })
        .finally(() => {
          confirming = false;
        });
    },
  };
}
