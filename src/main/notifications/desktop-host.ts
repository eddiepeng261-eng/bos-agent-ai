import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { scheduledSnapshotSchema } from "../../shared/scheduled";
import { resolveSupportedLocale } from "../../shared/locale";
import type { OmpDesktopProjection } from "../omp/desktop-projection";
import type { NotificationHost } from "./service";

/** Adapt desktop storage and window ownership to the notification service. */
export function desktopNotificationHost(
  hostRoot: string,
  projection: Pick<OmpDesktopProjection, "index" | "localePreference">,
  systemLocale: () => string,
  window: Pick<NotificationHost, "windowState" | "restoreWindow" | "emit">,
): NotificationHost {
  return {
    ...window,
    isSessionOwned: async (id) => !!(await projection.index.get(id)),
    isScheduledRunOwned: async (taskId, runId) => {
      try {
        const saved = scheduledSnapshotSchema.parse(
          JSON.parse(
            await readFile(join(hostRoot, "scheduled", "tasks.json"), "utf8"),
          ),
        );
        return (
          saved.tasks.some((task) => task.id === taskId) &&
          saved.runs.some((run) => run.taskId === taskId && run.id === runId)
        );
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
        throw error;
      }
    },
    sessionTitle: async (id) => (await projection.index.get(id))?.title ?? "",
    locale: async () => {
      const locale = resolveSupportedLocale(
        await projection.localePreference(),
        systemLocale(),
      );
      return locale === "ja-JP" ? "en-US" : locale;
    },
    log: (code, identity) => {
      process.stderr.write(
        JSON.stringify({ operation: "notification", code, ...identity }) + "\n",
      );
    },
  };
}
