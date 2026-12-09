import type { NotificationBackend } from "./service";
export function createElectronNotificationBackend(
  factory: typeof import("electron").Notification,
): NotificationBackend {
  return {
    isSupported: () => factory.isSupported(),
    show: (notice, callbacks) => {
      const notification = new factory({
        title: notice.title,
        body: notice.body,
        silent: notice.silent,
      });
      notification.on("click", callbacks.onClick);
      notification.on("failed", callbacks.onFailed);
      notification.on("close", callbacks.onClosed);
      notification.show();
      return {
        close: () => {
          notification.removeAllListeners();
          notification.close();
        },
      };
    },
  };
}
