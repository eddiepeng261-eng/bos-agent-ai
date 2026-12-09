import type { CredentialStore } from "../credential-store.js";
import type { OmpIpcMain, OmpIpcWindow } from "../ipc.js";
import type { HostDiagnosticsAdapter } from "../diagnostics/host-adapter.js";
import {
  diagnosticsOperationReference,
  diagnosticsSessionReference,
  diagnosticsReference,
} from "../diagnostics/omp-adapter.js";
import { FigmaService } from "./service.js";
import { FigmaToolBridge } from "./tool-bridge.js";
import { registerFigmaIpc } from "./ipc.js";

export async function createFigmaIntegration(options: {
  credentials: CredentialStore;
  ipcMain: OmpIpcMain;
  window: () => OmpIpcWindow | undefined;
  diagnostics?: HostDiagnosticsAdapter;
}) {
  const service = new FigmaService({
    credentials: options.credentials,
    observe: ({ operationId, sessionId, processGeneration, ...fields }) => {
      options.diagnostics?.recordFigma(
        {
          hostOperationId: diagnosticsOperationReference(operationId),
          ...(sessionId
            ? { sessionId: diagnosticsSessionReference(sessionId) }
            : {}),
          ...(processGeneration
            ? {
                processGeneration: diagnosticsReference(
                  "process",
                  processGeneration,
                ),
              }
            : {}),
        },
        fields,
      );
    },
  });
  const bridge = new FigmaToolBridge(service);
  await bridge.start();
  registerFigmaIpc(options.ipcMain, options.window, service);
  return {
    bridge,
    async close() {
      service.close();
      await bridge.close();
    },
  };
}
