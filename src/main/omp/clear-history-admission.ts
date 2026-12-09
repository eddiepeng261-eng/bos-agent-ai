import type { OmpConversationAdapter } from "./agent-adapter";

/** Reserve all conversation admission before checking and clearing history. */
export function runHistoryClear<T>(
  adapter: Pick<OmpConversationAdapter, "hasActiveTasks" | "runConfigurationOperation">,
  clear: () => Promise<T>,
): Promise<T> {
  if (adapter.hasActiveTasks())
    return Promise.reject(new Error("仍有任务未结束，请先停止任务后重试"));
  return adapter.runConfigurationOperation(clear);
}
