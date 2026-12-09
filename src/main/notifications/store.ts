import { copyFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { constants } from "node:fs";
import { readOptionalTextAsync, writeAtomicFileAsync } from "../../infrastructure/atomic-file.js";
import { SerialQueue } from "../../shared/serial-queue";
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  MAX_UNREAD,
  notificationStoredStateSchema,
  type NotificationStoredState,
} from "../../shared/notifications";

export class NotificationStore {
  private readonly queue = new SerialQueue();
  private initialization:
    | Promise<{ state: NotificationStoredState; error: "store_corrupt" | null }>
    | undefined;
  private state: NotificationStoredState = {
    version: 1,
    preferences: { ...DEFAULT_NOTIFICATION_PREFERENCES },
    unread: [],
  };
  private corrupt = false;
  private readonly path: string;
  constructor(hostRoot: string) {
    this.path = join(hostRoot, "notifications.json");
  }
  async load(): Promise<{
    state: NotificationStoredState;
    error: "store_corrupt" | null;
  }> {
    await (this.initialization ??= this.read());
    return {
      state: structuredClone(this.state),
      error: this.corrupt ? "store_corrupt" : null,
    };
  }
  private async read() {
    const raw = await readOptionalTextAsync(this.path);
    if (raw === undefined) return { state: this.state, error: null };
    try {
      this.state = notificationStoredStateSchema.parse(JSON.parse(raw));
    } catch {
      this.corrupt = true;
      await copyFile(
        this.path,
        `${this.path}.corrupt-${randomUUID()}`,
        constants.COPYFILE_EXCL,
      );
    }
    return {
      state: this.state,
      error: this.corrupt ? ("store_corrupt" as const) : null,
    };
  }
  async update(
    change: (previous: NotificationStoredState) => NotificationStoredState,
  ): Promise<NotificationStoredState> {
    return this.queue.run(async () => {
      await this.load();
      if (this.corrupt) throw new Error("store_corrupt");
      const proposed = change(structuredClone(this.state));
      const next = notificationStoredStateSchema.parse({
        ...proposed,
        unread: proposed.unread.slice(-MAX_UNREAD),
      });
      await writeAtomicFileAsync(this.path, JSON.stringify(next) + "\n");
      this.state = next;
      return structuredClone(next);
    });
  }
}
