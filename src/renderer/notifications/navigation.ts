import type { NotificationActivation } from "../../shared/notifications";
export interface NotificationNavigationDependencies {
  canLeave(): Promise<boolean>;
  openSession(
    id: string,
    active: () => boolean,
  ): Promise<"opened" | "archived" | "unavailable">;
  showWorkspace(): void;
  openScheduledRun(
    taskId: string,
    runId: string,
    active: () => boolean,
  ): Promise<"opened" | "unavailable">;
  openSettings(): void;
  openArchivedList(sessionId: string): void;
  unavailable(kind: "session" | "scheduledRun"): void;
  ack(id: string): Promise<void>;
}
export function createNotificationNavigationController() {
  let current: string | null = null;
  const handled = new Set<string>();
  const inFlight = new Set<string>();
  return {
    async handle(
      activation: NotificationActivation,
      deps: NotificationNavigationDependencies,
    ): Promise<"handled" | "deferred"> {
      current = activation.id;
      const active = () => current === activation.id;
      if (handled.has(activation.id)) return "handled";
      if (inFlight.has(activation.id)) return "deferred";
      inFlight.add(activation.id);
      try {
        if (!(await deps.canLeave()) || !active()) return "deferred";
        const target = activation.destination;
        if (target.kind === "session") {
          const result = await deps.openSession(target.sessionId, active);
          if (!active()) return "deferred";
          if (result === "archived") deps.openArchivedList(target.sessionId);
          else {
            deps.showWorkspace();
            if (result === "unavailable") deps.unavailable("session");
          }
        } else if (target.kind === "scheduledRun") {
          const result = await deps.openScheduledRun(
            target.taskId,
            target.runId,
            active,
          );
          if (!active()) return "deferred";
          if (result === "unavailable") deps.unavailable("scheduledRun");
        } else if (target.kind !== "deviceAuthorization") deps.openSettings();
        if (!active()) return "deferred";
        await deps.ack(activation.id);
        handled.add(activation.id);
        if (handled.size > 256) handled.delete(handled.values().next().value!);
        return "handled";
      } finally {
        inFlight.delete(activation.id);
      }
    },
  };
}
