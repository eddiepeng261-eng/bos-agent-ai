import { useDoctor } from "../doctor/context";
import { useStore } from "zustand";
import type { DesktopController } from "../useDesktop";
import { ModelConnectionsPage } from "./ModelConnectionsPage";
import { createAuthHandlers } from "./auth-handlers";

export function ModelConnectionSettings({
  desktop,
  agentBusy,
}: {
  desktop: DesktopController;
  agentBusy: boolean;
}) {
  const auth = useStore(desktop.authStore, (state) => state);
  const { openDoctor } = useDoctor();
  const { config, busy, crashed } = desktop;
  return (
    <ModelConnectionsPage
      auth={auth}
      currentProvider={config?.provider}
      currentModel={config?.model}
      disabled={busy || crashed}
      agentBusy={agentBusy}
      onRetryCredentials={async () => {
        try {
          await desktop.refresh();
        } catch (error) {
          desktop.failure(error);
        }
      }}
      onOpenDiagnostics={() => openDoctor()}
      {...createAuthHandlers(desktop.authAction)}
    />
  );
}
