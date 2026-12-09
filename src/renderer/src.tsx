import { installRendererFailureReporting } from "./application-failures";
import { createFileWorkbenchStore } from "./files/store";
import { FileWorkbenchProvider } from "./files/owner";
import "./ui/react-bits/GradientText.css";
import React, { lazy, Suspense } from "react";
import { Toast } from "@heroui/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { createQueryClient } from "./wiring/query-client";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { StartupRecoveryWindow, WorkspaceErrorBoundary } from "./StartupRecovery";
import { LocaleGate } from "./i18n";
import { syncDocumentTheme } from "./theme";
import "./styles.css";
import "./usage/model-quota.css";
import "./ai-connections/ProviderSelect.css";
import "./layout/cube-workspace.css";
import "./ui/ContextMenu.css";
import { isWindows } from "./platform";
import { installKeyboardFocus } from "./ui/keyboard-focus";

const stopThemeSync = syncDocumentTheme();
const stopKeyboardFocus = installKeyboardFocus(document);
if (isWindows) document.documentElement.setAttribute("data-windows", "");
const queryClient = createQueryClient();
const fileWorkbench = createFileWorkbenchStore();
const isStartupRecovery = window.location.hash === "#/startup-recovery";
const isDebugTraceWindow = window.location.hash === "#/debug-trace";
const DebugTracePanel = lazy(() =>
  import("./debug-trace/DebugTracePanel").then((module) => ({
    default: module.DebugTracePanel,
  })),
);
if (isDebugTraceWindow) document.title = "Bosagent Debugger";
const stopFailureReporting = installRendererFailureReporting();
if (import.meta.hot) import.meta.hot.dispose(stopFailureReporting);
const root = createRoot(document.getElementById("root")!);
// Re-evaluating the entry during HMR must release the previous owner tree.
// Otherwise its bridge subscriptions and Query cache survive the new root.
import.meta.hot?.dispose(() => {
  root.unmount();
  queryClient.clear();
  stopThemeSync();
  stopKeyboardFocus();
});
root.render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <LocaleGate>
        {isDebugTraceWindow ? (
          <Suspense
            fallback={<div className="h-screen w-full bg-background" />}
          >
            <DebugTracePanel />
          </Suspense>
        ) : isStartupRecovery ? (
          <StartupRecoveryWindow />
        ) : (
          <WorkspaceErrorBoundary>
            <FileWorkbenchProvider owner={fileWorkbench}><App /></FileWorkbenchProvider>
          </WorkspaceErrorBoundary>
        )}
        <Toast.Provider
          placement="top"
          style={{ top: 48 }}
          maxVisibleToasts={3}
        />
      </LocaleGate>
    </QueryClientProvider>
  </React.StrictMode>,
);
