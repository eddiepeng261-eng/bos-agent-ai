import { join } from "node:path";
import {
  readOptionalText,
  writeAtomicFile,
} from "../../infrastructure/atomic-file.js";
import { withBooleanSetting } from "./config-yaml.js";

export const TODO_REMINDERS_SECTION = "todo";
export const TODO_REMINDERS_KEY = "reminders";

/**
 * OMP appends a hidden developer reminder and schedules a fresh turn when a
 * turn ends with unfinished todos (`TodoTracker.checkCompletion`). That is the
 * mechanism behind a stopped long task restarting itself, so Bosagent pins
 * stop-time reminders off. The `todo` tool and the list users see stay
 * available; only the automatic continuation goes away.
 */
export function withTodoRemindersDisabled(source: string): string {
  return withBooleanSetting(
    source,
    TODO_REMINDERS_SECTION,
    TODO_REMINDERS_KEY,
    false,
  );
}

export function ensureTodoRemindersDisabled(configDirectory: string): void {
  const path = join(configDirectory, "config.yml");
  const current = readOptionalText(path) ?? "";
  const next = withTodoRemindersDisabled(current);
  if (next !== current) writeAtomicFile(path, next);
}
