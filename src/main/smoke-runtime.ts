import type { BrowserWindow } from "electron";
import type { DesktopStartupProfile } from "./initial-smoke-roots.js";
import type { OmpDesktopProjection } from "./omp/desktop-projection.js";
import type { OmpAgentProjection } from "./omp/agent-adapter.js";
import type { OmpModelSelection } from "../shared/omp-connections.js";
import type { ResolvedDoctorModel, DoctorAgentService } from "./doctor/agent-service.js";
import type { DoctorWorkflowService } from "./doctor/workflow-service.js";
import type { DiagnosticsService } from "./diagnostics/service.js";
import type { OmpDiagnosticsAdapter } from "./diagnostics/omp-adapter.js";
import type { OmpProcessObservation } from "./omp/process-manager.js";
import type { NotificationService } from "./notifications/service.js";
import type { ScheduledTaskService } from "./scheduled-task-service.js";
import type { BrowserService } from "./computer-use/service.js";
import type { CredentialStore } from "./credential-store.js";
import type { OpenAiCompatibleCatalogFetch } from "./omp/openai-compatible-network.js";
import type { OpenAiCompatibleCatalogClient } from "./omp/openai-compatible-catalog.js";
import type { NotificationBackend } from "./notifications/service.js";

export interface SmokeRendererLoadedContext {
  getMainWindow: () => BrowserWindow | null;
  preloadPath: string;
  diagnosticsAppBootId: string;
  businessHostStarted: () => boolean;
  getDiagnosticsService: () => DiagnosticsService | undefined;
  getDiagnosticsAdapter: () => OmpDiagnosticsAdapter | undefined;
  ensureDoctorDiagnostics: () => Promise<DiagnosticsService>;
  getDoctorWorkflowService: () => DoctorWorkflowService;
  getDoctorAgentService: () => DoctorAgentService;
  getNotificationService: () => NotificationService | undefined;
  desktopAgentProjection: OmpAgentProjection;
  getScheduledTaskService: () => ScheduledTaskService | undefined;
  getBrowserService: () => BrowserService | undefined;
  getCredentialStore: () => Promise<CredentialStore>;
  stopSession: (id: string) => Promise<void>;
  shutdown: () => Promise<void>;
}

export interface SmokeRuntime {
  notificationBackend?: NotificationBackend;
  chatAttachmentPaths?: () => string[];
  completeMcpOAuthBrowser?: (url: string) => Promise<void>;
  credentialVerificationFetch?: OpenAiCompatibleCatalogFetch;
  createCredentialCatalogClient?: () => OpenAiCompatibleCatalogClient;
  observeDesktopDiagnostics?: (
    adapter: OmpDiagnosticsAdapter,
    observation: OmpProcessObservation,
  ) => void;
  diagnosticsWorkflow?: {
    target: (selection: OmpModelSelection) => ReturnType<typeof import("./diagnostics-workflow-smoke-test.js").diagnosticsWorkflowSmokeTarget>;
    resolveModel: (selection: OmpModelSelection) => ResolvedDoctorModel;
    configuredProviders: () => string[];
    upload: (path: string, note: string) => Promise<string>;
    dialogs: {
      chooseFiles: () => Promise<readonly string[]>;
      chooseSavePath: () => Promise<string | null>;
    };
  };
  wrapProjection: (projection: OmpDesktopProjection) => void;
  installStartupLoadingTrace: (window: BrowserWindow) => Promise<void>;
  prepareAll: () => Promise<void>;
  runOnRendererLoaded: (
    ownedWindow: BrowserWindow,
    ctx: SmokeRendererLoadedContext,
  ) => void;
}

/**
 * Dynamically loads only the smoke module(s) activated by CLI flags.
 * When __BOSAGENT_SMOKE__ is false (release builds), Rollup tree-shakes every
 * smoke module out of the production bundle completely.
 */
export async function loadSmokeRuntime(
  profile: DesktopStartupProfile,
): Promise<SmokeRuntime | undefined> {
  if (!__BOSAGENT_SMOKE__) return undefined;
  if (!profile.isSmokeTest) return undefined;

  let notificationSmokeStarted = false;
  let windowLifecycleSmokeStarted = false;

  const notificationMod =
    profile.notificationSmokeRoot
      ? await import("./notification-smoke-test")
      : undefined;
  const chatMod = profile.chatSmokeRoot
    ? await import("./chat-smoke-test.js")
    : undefined;
  const reviewMod =
    profile.uiParityProfile === "review"
      ? await import("./review-query-smoke-test")
      : undefined;
  const mcpMod = profile.mcpSmokeRoot
    ? await import("./mcp-smoke-test.js")
    : undefined;
  const credentialMod = profile.credentialSmokeRoot
    ? await import("./credential-smoke-test.js")
    : undefined;
  const diagnosticsDesktopMod = profile.diagnosticsDesktopRoot
    ? await import("./diagnostics-desktop-smoke-test.js")
    : undefined;
  const diagnosticsWorkflowMod = profile.diagnosticsWorkflowSmokeRoot
    ? await import("./diagnostics-workflow-smoke-test.js")
    : undefined;
  const windowLifecycleMod = profile.windowLifecycleSmokeRoot
    ? await import("./window-lifecycle-smoke-test.js")
    : undefined;

  if (profile.windowLifecycleSmokeRoot && windowLifecycleMod) {
    windowLifecycleMod.prepareWindowLifecycleSmoke(
      profile.windowLifecycleSmokeRoot,
    );
  }

  return {
    notificationBackend: notificationMod?.notificationSmokeBackend,
    chatAttachmentPaths: chatMod?.chatSmokeAttachmentPaths,
    completeMcpOAuthBrowser: mcpMod?.completeMcpSmokeOAuthBrowser,
    credentialVerificationFetch: credentialMod?.credentialSmokeVerificationFetch,
    createCredentialCatalogClient: credentialMod?.createCredentialSmokeCatalogClient,
    observeDesktopDiagnostics: diagnosticsDesktopMod?.observeDesktopDiagnostics,
    diagnosticsWorkflow: diagnosticsWorkflowMod
      ? {
          target: diagnosticsWorkflowMod.diagnosticsWorkflowSmokeTarget,
          resolveModel: diagnosticsWorkflowMod.resolveDiagnosticsWorkflowSmokeModel,
          configuredProviders:
            diagnosticsWorkflowMod.diagnosticsWorkflowSmokeConfiguredProviders,
          upload: diagnosticsWorkflowMod.diagnosticsWorkflowSmokeUpload,
          dialogs: diagnosticsWorkflowMod.diagnosticsWorkflowSmokeDialogs,
        }
      : undefined,

    wrapProjection(projection: OmpDesktopProjection) {
      if (profile.chatSmokeRoot && chatMod) {
        chatMod.wrapChatSmokeProjection(projection);
      }
      if (profile.uiParityProfile === "review" && reviewMod) {
        reviewMod.wrapReviewQuerySmokeProjection(projection);
      }
    },

    async installStartupLoadingTrace(window: BrowserWindow) {
      if (profile.uiParityProfile !== "welcome") return;
      const mod = await import("./startup-loading-smoke-test");
      await mod.installStartupLoadingTrace(window);
    },

    async prepareAll() {
      if (profile.realModelSmokeRoot) {
        const source = process.argv
          .find((arg) => arg.startsWith("--credential-source="))
          ?.slice("--credential-source=".length);
        const model = process.argv
          .find((arg) => arg.startsWith("--model-id="))
          ?.slice("--model-id=".length);
        if (!source || !model) {
          throw new Error(
            "Real model smoke requires an explicit credential source and model id",
          );
        }
        const mod = await import("./real-model-smoke-test.js");
        await mod.prepareRealModelSmoke(profile.realModelSmokeRoot, source, model);
      }
      if (profile.notificationSmokeRoot && notificationMod) {
        await notificationMod.prepareNotificationSmoke(
          profile.notificationSmokeRoot,
        );
      }
      if (profile.subagentSmokeRoot) {
        const mod = await import("./subagent-smoke-test.js");
        await mod.prepareSubagentSmoke(profile.subagentSmokeRoot);
      }
      if (profile.scheduledSmokeRoot && !profile.scheduledRestartRoot) {
        const mod = await import("./scheduled-tasks-smoke-test.js");
        await mod.prepareScheduledTasksSmoke(profile.scheduledSmokeRoot);
      }
      if (profile.task6dSmokeRoot) {
        const mod = await import("./task6d-smoke-test.js");
        await mod.prepareTask6dSmoke(profile.task6dSmokeRoot);
      }
      if (profile.chatSmokeRoot && chatMod) {
        await chatMod.prepareChatSmoke(profile.chatSmokeRoot);
      }
      if (profile.mcpSmokeRoot && mcpMod) {
        await mcpMod.prepareMcpSmoke(profile.mcpSmokeRoot);
      }
      if (profile.diagnosticsDesktopRoot && diagnosticsDesktopMod) {
        await diagnosticsDesktopMod.prepareDiagnosticsDesktop();
      }
      if (profile.doctorSmokeRoot) {
        const mod = await import("./doctor-smoke-test.js");
        await mod.prepareDoctorSmoke();
      }
      if (profile.diagnosticsWorkflowSmokeRoot && diagnosticsWorkflowMod) {
        await diagnosticsWorkflowMod.setupDiagnosticsWorkflowSmoke();
      }
      if (profile.browserSmokeRoot) {
        const mod = await import("./browser-ui-smoke-test");
        await mod.prepareBrowserUiSmoke(profile.browserSmokeRoot);
      }
    },

    runOnRendererLoaded(ownedWindow, ctx) {
      if (profile.diagnosticsWorkflowSmokeRoot && diagnosticsWorkflowMod) {
        void diagnosticsWorkflowMod.runDiagnosticsWorkflowSmoke(ownedWindow, {
          businessHostStarted: ctx.businessHostStarted,
          getDiagnostics: async () => {
            const service = ctx.getDiagnosticsService();
            if (!service) {
              throw new Error("synthetic diagnostics writer unavailable");
            }
            await service.ready();
            return service;
          },
          getWorkflow: async () => ctx.getDoctorWorkflowService(),
          getAgent: async () => ctx.getDoctorAgentService(),
          shutdown: ctx.shutdown,
        });
        return;
      }
      if (profile.doctorSmokeRoot) {
        void import("./doctor-smoke-test.js").then((mod) =>
          mod.runDoctorSmoke(ownedWindow, {
            shutdown: ctx.shutdown,
            businessHostStarted: ctx.businessHostStarted,
            diagnostics: ctx.ensureDoctorDiagnostics,
          }),
        );
        return;
      }
      if (profile.diagnosticsDesktopRoot && diagnosticsDesktopMod) {
        void diagnosticsDesktopMod.runDiagnosticsDesktop(ownedWindow, {
          appBootId: ctx.diagnosticsAppBootId,
          shutdown: ctx.shutdown,
          service: ctx.getDiagnosticsService,
          adapter: ctx.getDiagnosticsAdapter,
        });
        return;
      }
      const mainWindow = ctx.getMainWindow();
      if (!mainWindow) return;

      if (profile.notificationSmokeRoot && notificationMod) {
        if (!notificationSmokeStarted) {
          notificationSmokeStarted = true;
          void notificationMod.runNotificationSmoke(mainWindow, {
            service: ctx.getNotificationService()!,
            projection: ctx.desktopAgentProjection,
            scheduledTasks: ctx.getScheduledTaskService()!,
            getWindow: ctx.getMainWindow,
            shutdown: ctx.shutdown,
            root: profile.notificationSmokeRoot,
            native: profile.notificationSmokeNative,
          });
        }
      } else if (profile.windowLifecycleSmokeRoot && windowLifecycleMod) {
        if (!windowLifecycleSmokeStarted) {
          windowLifecycleSmokeStarted = true;
          void windowLifecycleMod.runWindowLifecycleSmoke(mainWindow, {
            shutdown: ctx.shutdown,
            verifyFocus: false,
          });
        }
      } else if (profile.chatSmokeRoot && chatMod) {
        void chatMod.runChatSmokeTest(mainWindow, {
          root: profile.chatSmokeRoot,
          shutdown: ctx.shutdown,
        });
      } else if (profile.scheduledSmokeRoot) {
        void import("./scheduled-tasks-smoke-test.js").then((mod) =>
          mod.runScheduledTasksSmoke(mainWindow, {
            root: profile.scheduledSmokeRoot!,
            restart: Boolean(profile.scheduledRestartRoot),
            shutdown: ctx.shutdown,
          }),
        );
      } else if (profile.browserSmokeRoot) {
        void import("./browser-smoke-test.js").then((mod) =>
          mod.runBrowserSmoke(mainWindow, {
            root: profile.browserSmokeRoot!,
            service: ctx.getBrowserService()!,
            shutdown: ctx.shutdown,
          }),
        );
      } else if (profile.task6dSmokeRoot) {
        void import("./task6d-smoke-test.js").then((mod) =>
          mod.runTask6dSmoke(mainWindow, {
            root: profile.task6dSmokeRoot!,
            shutdown: ctx.shutdown,
          }),
        );
      } else if (profile.subagentSmokeRoot) {
        void import("./subagent-smoke-test.js").then((mod) =>
          mod.runSubagentSmoke(mainWindow, {
            root: profile.subagentSmokeRoot!,
            shutdown: ctx.shutdown,
          }),
        );
      } else if (profile.mcpSmokeRoot && mcpMod) {
        void mcpMod.runMcpSmokeTest(mainWindow, {
          root: profile.mcpSmokeRoot,
          shutdown: ctx.shutdown,
        });
      } else if (profile.realModelSmokeRoot) {
        void import("./real-model-smoke-test.js").then((mod) =>
          mod.runRealModelSmoke(mainWindow, {
            root: profile.realModelSmokeRoot!,
            shutdown: ctx.shutdown,
            stopSession: ctx.stopSession,
          }),
        );
      } else if (profile.credentialSmokeRoot && credentialMod) {
        void credentialMod.runCredentialSmokeTest(mainWindow, {
          root: profile.credentialSmokeRoot,
          getCredentialStore: ctx.getCredentialStore,
          shutdown: ctx.shutdown,
        });
      } else if (profile.uiParityProfile) {
        void import("./smoke-test").then((mod) =>
          mod.runUiParitySmokeTest(mainWindow, profile.uiParityProfile!),
        );
      } else if (profile.isSmokeTest) {
        void import("./smoke-test").then((mod) => mod.runSmokeTest(mainWindow));
      }
    },
  };
}
