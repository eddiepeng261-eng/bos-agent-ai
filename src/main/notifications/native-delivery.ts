import {
  MAX_NATIVE_NOTICES,
  type NotificationActivation,
  type NotificationTarget,
} from "../../shared/notifications";
import type { DeviceAuthorizationTarget } from "../../shared/device-authorization-notification";
export type NoticeTarget = NotificationTarget | DeviceAuthorizationTarget;
export type SystemNotice = {
  id: string;
  title: string;
  body: string;
  silent: boolean;
  activation: NotificationActivation;
};
export interface NotificationBackend {
  isSupported(): boolean;
  show(
    notice: SystemNotice,
    callbacks: {
      onClick(): void;
      onFailed(): void;
      onClosed(): void;
    },
  ): { close(): void };
}

/** Own native handles and isolate platform callback failures from notification facts. */
export class NativeNotificationDelivery {
  private readonly handles = new Map<
    string,
    { close(): void; target: NoticeTarget | null }
  >();
  private disposed = false;
  constructor(
    private readonly backend: NotificationBackend,
    private readonly activate: (activation: NotificationActivation) => void,
    private readonly failed: () => void,
  ) {}
  supported(): boolean {
    try {
      return this.backend.isSupported();
    } catch {
      return false;
    }
  }
  show(
    notice: SystemNotice,
    target: NoticeTarget | null,
    valid = () => true,
  ): boolean {
    if (this.disposed) return false;
    let done = false,
      failed = false;
    const clear = () => {
      done = true;
      this.handles.delete(notice.id);
    };
    try {
      const handle = this.backend.show(notice, {
        onClick: () => {
          if (done || this.disposed || !valid()) return;
          clear();
          this.activate(notice.activation);
        },
        onFailed: () => {
          if (done || this.disposed) return;
          failed = true;
          clear();
          this.failed();
        },
        onClosed: clear,
      });
      if (!done)
        this.handles.set(notice.id, {
          close: () => {
            clear();
            handle.close();
          },
          target,
        });
      while (this.handles.size > MAX_NATIVE_NOTICES) {
        const entry = this.handles.values().next().value!;
        try {
          entry.close();
        } catch {
          /* clear precedes native cleanup. */
        }
      }
      return !failed;
    } catch {
      clear();
      this.failed();
      return false;
    }
  }
  closeWhere(predicate: (target: NoticeTarget) => boolean): void {
    for (const entry of this.handles.values()) {
      if (entry.target && predicate(entry.target)) {
        try {
          entry.close();
        } catch {
          /* Best effort native cleanup. */
        }
      }
    }
  }
  async reconcile(
    owns: (target: NoticeTarget) => Promise<boolean>,
  ): Promise<void> {
    for (const entry of this.handles.values()) {
      if (entry.target && !(await owns(entry.target).catch(() => true))) {
        try {
          entry.close();
        } catch {
          /* Best effort native cleanup. */
        }
      }
    }
  }
  dispose(): void {
    this.disposed = true;
    for (const entry of this.handles.values()) {
      try {
        entry.close();
      } catch {
        /* Best effort native cleanup. */
      }
    }
    this.handles.clear();
  }
}
