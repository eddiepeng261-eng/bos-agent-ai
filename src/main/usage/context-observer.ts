import { z } from "zod";
import type { OmpDataPaths } from "../omp/data-paths";
import type { OmpProcessManager } from "../omp/process-manager";
import type { BosagentRuntimeEvent } from "../../transport/omp-event-projector";
import { usageService } from "./service";

const contextState = z.object({
  model: z.object({
    provider: z.string().min(1).max(180),
    id: z.string().min(1).max(400),
  }),
  isStreaming: z.literal(false),
  isCompacting: z.literal(false),
  contextUsage: z.object({
    tokens: z.number().int().nonnegative(),
    contextWindow: z.number().int().positive(),
  }),
});

export function observeUsageContext(
  paths: OmpDataPaths,
  manager: OmpProcessManager,
) {
  const running = new Set<string>();
  return (event: BosagentRuntimeEvent) => {
    if (
      event.type !== "runtime.settled" ||
      running.size >= 4 ||
      running.has(event.sessionId)
    )
      return;
    const sessionId = event.sessionId;
    running.add(sessionId);
    void manager
      .request(sessionId, { type: "get_state" }, { timeoutMs: 1000 })
      .then(async (response) => {
        const state = contextState.safeParse(response);
        if (!state.success) return;
        const { model, contextUsage } = state.data;
        await usageService(paths).run({
          context: {
            sessionId,
            time: Date.now(),
            model: `${model.provider}/${model.id}`,
            tokens: contextUsage.tokens,
            window: contextUsage.contextWindow,
          },
        });
      })
      .catch(() => undefined)
      .finally(() => running.delete(sessionId));
  };
}
