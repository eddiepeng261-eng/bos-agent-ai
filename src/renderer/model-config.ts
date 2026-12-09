import { isCancelledError, queryOptions, type QueryClient } from "@tanstack/react-query";
import type { AgentCommand } from "../shared/agent";
import type { DesktopBridge } from "../shared/protocol";
import { parseUserFacingError } from "../shared/user-error";

const queryKey = ["model-config"] as const;
const configActions = new Set<AgentCommand["action"]>([
  "config", "saveConfig", "savePermissions", "setDefaultModel",
  "selectModel", "setImageModel", "setThinking",
]);

/** Main owns configuration; Query owns its one renderer snapshot. Counters
 * order reads/command replies without retaining a second copy of the data. */
export class ModelConfigController {
  private sequence = 0;
  private active = true;
  readonly query;

  constructor(private readonly api: () => Pick<DesktopBridge, "agent">,
    private readonly client: QueryClient) {
    this.query = queryOptions({
      queryKey,
      queryFn: async ({ signal }) => {
        signal.throwIfAborted();
        const result = await this.api().agent({ action: "config" });
        signal.throwIfAborted();
        if (!result.config) throw new Error("Model configuration is unavailable");
        return result.config;
      },
      // Startup and committed-change events explicitly read. Observers share
      // the cache without adding focus/reconnect polling or command retries.
      enabled: false,
      staleTime: Infinity,
      networkMode: "always",
      retry: false,
    });
  }

  activate() {
    this.active = true;
    this.sequence++;
  }

  dispose() {
    this.active = false;
    this.sequence++;
    void this.client.cancelQueries({ queryKey, exact: true });
  }

  async refresh() {
    const sequence = ++this.sequence;
    await this.client.cancelQueries({ queryKey, exact: true });
    if (!this.active || sequence !== this.sequence) return;
    try {
      return await this.client.fetchQuery({ ...this.query, staleTime: 0 });
    } catch (error) {
      // A newer event or command owns the cache now; cancellation is not a
      // failed user operation. Suppress errors from a retired mount as well.
      if (isCancelledError(error) || !this.active || sequence !== this.sequence) return;
      throw error;
    }
  }

  async execute(command: AgentCommand) {
    if (!configActions.has(command.action)) return this.api().agent(command);
    const sequence = ++this.sequence;
    await this.client.cancelQueries({ queryKey, exact: true });
    try {
      const result = await this.api().agent(command);
      if (this.active && sequence === this.sequence && result.config)
        this.client.setQueryData(queryKey, result.config);
      return result;
    } catch (error) {
      if (this.active && sequence === this.sequence &&
        parseUserFacingError(error)?.code === "config_changed") {
        // The user must choose again against refreshed state. Never replay a
        // rejected write, even if the same level is still supported.
        await this.refresh().catch(() => undefined);
      }
      throw error;
    }
  }
}
