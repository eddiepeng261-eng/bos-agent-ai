import { ompStderrObserver } from './desktop-evidence/omp-stderr.js';
import { registerApplicationDiagnostics } from "./diagnostics/application-ipc.js";
import { registerDoctorIpc } from "./doctor/ipc.js";
import { doctorFaultTime, diagnosticTimeWindow } from "./doctor/evidence-scope.js";
import { createObservedIpc, recordConversationFailure, hostBoundaryRecorder, applicationFailureResult } from './diagnostics/application-errors.js';
import { resolveDoctorFailureReference } from './doctor/failure-reference.js';
import { observeUsageContext } from "./usage/context-observer";
import { prepareUsageDeletion } from "./usage/service";
import { registerUsageIpc } from "./usage/ipc";
import { userDataDirectory } from "./user-data-directory";
import { desktopStartupProfile } from "./desktop-startup-profile.js";
import { setSingleInstanceActivation } from "./desktop-single-instance.js";
import { DesktopEvidenceCoordinator } from "./desktop-evidence/coordinator.js";
import { executeSubagentOrchestration } from "./omp/subagent-commands";
import { DesktopShutdown } from "./desktop-shutdown";
import { updateAdmission } from "./updates/admission";
import { decideRuntimeApproval } from "./omp/runtime-approval-decision";
import { ScopedWriteReviewReceipts } from "./omp/scoped-write-review-receipts";
import { approvalRecentActions } from "./omp/approval-review-policy";
import { createQuitLifecycle, quitDialogOptions } from "./quit-lifecycle";
import { ProjectRenameBridge } from "./omp/project-rename-bridge";
import { OmpModelCapabilities } from "./omp/model-capabilities";
import { createFigmaIntegration } from "./figma/integration";
import { createDesktopApprovalResponder } from "./omp/desktop-approvals.js";
import { conversationRuntime } from "./omp/conversation-runtime";
import { computerSessionTransport } from "./computer-use/session-transport";
import { conversationInput } from "./omp/conversation-input.js";
import { OmpModelGateway } from "./omp/model-gateway.js";
import { NotificationService } from "./notifications/service";
import { createElectronNotificationBackend } from "./notifications/electron-adapter";
import { desktopNotificationHost } from "./notifications/desktop-host";
import { resolveSupportedLocale } from "../shared/locale";
import { ScheduledToolBridge } from "./omp/scheduled-tool-bridge";
import { runDesktopStartup } from "./desktop-startup";
import { runHistoryClear } from "./omp/clear-history-admission";
import { resolveOwnedBrowserSession } from "./omp/browser-session";
import { loadRendererEntry } from "./renderer-entry";
import { assertTrustedOmpIpcSender } from "./ipc.js";
import { loadSmokeRuntime, type SmokeRuntime } from "./smoke-runtime.js";
import { createHash, randomUUID } from "node:crypto";
import type { BosagentRuntimeEvent } from "../transport/omp-event-projector.js";
import { DiagnosticsService } from "./diagnostics/service.js";
import { HostDiagnosticsAdapter } from "./diagnostics/host-adapter.js";
import { ApprovalDiagnostics } from "./diagnostics/approval-observer.js";
import { RuntimeProgressDiagnostics } from "./diagnostics/runtime-progress.js";
import { DoctorService } from "./doctor/service.js";
import { DoctorOperationError } from "../shared/doctor.js";
import { OmpDiagnosticsAdapter, diagnosticsSessionReference, diagnosticsRunReference, diagnosticsReference, diagnosticsOperationReference, diagnosticsRpcReference } from "./diagnostics/omp-adapter.js";
import { persistWindowSize, readWindowSize } from "./window-size-preferences.js";
import diagnosticsSopText from "../../docs/specs/diagnostics-sop.md?raw";
import { DoctorWorkflowService } from "./doctor/workflow-service.js";
import { DoctorWorkflowError } from "../shared/doctor-workflow.js";
import { resolveDoctorObjects } from "./doctor/object-resolver.js";
import { DoctorAgentService, type ResolvedDoctorModel } from "./doctor/agent-service.js";
import type { DiagnosticsScope } from "../shared/diagnostics.js";
import { doctorAgentCommandSchema, doctorAgentReportReadSchema, type DoctorAgentReportReadResult } from "../shared/doctor-agent-bridge.js";
import type { OmpModelSelection } from "../shared/omp-connections.js";
import { resolveConfiguredModelTarget } from "./omp/configured-model-target";
import { DiagnosticsUiReader } from "./diagnostics/ui-reader.js";
import { readDoctorDiagnosticHistory } from './doctor/diagnostic-history.js';
import type { DoctorDiagnosticContext } from '../shared/doctor-diagnostic-context.js';
import { sharedDiagnosticsReadSchema, diagnosticsClearSessionSchema } from "../shared/diagnostics-ui.js";
import { DiagnosticsPublications } from "./diagnostics/publications.js";
import { createAtomicEvidenceSave } from "./diagnostics/atomic-save.js";
import { rendererHelloSchema, rendererQueueInteractionEnvelopeSchema, rendererReceiptEnvelopeSchema } from "../shared/diagnostics-publication.js";
import { BrowserService } from "./computer-use/service.js";
import { createCuaBackend, type CuaBackend } from "./computer-use/cua-backend.js";
import { createCuaStreamHost } from "./computer-use/cua-stream-host.js";
import type { DesktopCallContext } from "./computer-use/cua-desktop-service.js";
import { requestDesktopPermission as requestDesktopSystemPermission, checkDesktopPermissions } from "./computer-use/permission-requester.js";
import {
  app,
  Notification,
  BrowserWindow,
  dialog,
  ipcMain as electronIpcMain,
  nativeImage,
  nativeTheme,
  shell,
  utilityProcess,
} from "electron";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { HEALTH_CHECK_CHANNEL, IPC_CHANNELS } from "../shared/channels";
import { initialAgentState, type AgentState, type ToolCard } from "../shared/agent";
import { desktopHealthReplySchema } from "../shared/protocol";
import { createOmpDataPaths, resolveOmpDataPaths } from "./omp/data-paths";
import { CredentialStore } from "./credential-store";
import { listConfiguredProviders } from "./omp/configured-providers.js";
import { createLocalSecretStore } from "./local-credential-store.js";
import { LocalSecretStore } from "./local-secret-store.js";
import { OmpOAuthVault } from "./omp/oauth-vault.js";
import { OmpOAuthManager } from "./omp/oauth-manager.js";
import { applyProxyPreferences } from "./omp/proxy-config.js";
import { probeProxyConnection } from "./omp/proxy-probe.js";
import { OmpOAuthProcess } from "./omp/oauth-process.js";
import { mkdir, readFile } from "node:fs/promises";
import { CustomOpenAiCompatibleService } from "./omp/custom-openai-compatible-service.js";
import { CustomOpenAiCompatibleStore } from "./omp/custom-openai-compatible-store.js";
import { OpenAiCompatibleCatalogClient } from "./omp/openai-compatible-catalog.js";
import {
  OmpProcessManager,
} from "./omp/process-manager";
import { OmpSessionHost } from "./omp/session-host";
import { stopOmpRunBeforeBrowserCleanup } from "./stop-run.js";
import { OmpDesktopProjection } from "./omp/desktop-projection";
import type { KeepAwakeService } from "./keep-awake/service";
import { createKeepAwakeRuntime } from "./keep-awake/runtime";
import { automaticApprovalValue } from "./omp/approval-response.js";
import { mcpSandboxPaths } from "./omp/mcp-sandbox-paths.js";
import {
  applyNativeTheme,
  mainWindowTitleBar,
  paintWindow,
  installNavigationMaterial,
  WINDOW_BACKGROUNDS,
} from "./appearance";
import { ExpertStore } from "./experts/expert-store.js";
import { ScheduledTaskService } from "./scheduled-task-service.js";
import { registerOmpDesktopIpc } from "./omp/desktop-ipc";
import { listWorkspaceDirectory } from "../infrastructure/suggest-files.js";
import { readWorkspaceFilePreview } from "./workspace-file-preview.js";
import { OmpAuthAdapter } from "./omp/auth-adapter";
import { ModelConnectionVerifier } from "./omp/model-connection-verifier";
import {
  OmpCapabilitiesAdapter,
  executeOmpCapabilityAction,
} from "./omp/capabilities-adapter";
import type { McpCreateBridge } from "./omp/mcp-create-bridge.js";
import { startMcpCreateBridge } from "./omp/mcp-create-handler.js";
import { createSkillIntegration } from "./skills/integration";
import { desktopHostToolBindings, startScopedCommandBridge } from "./omp/host-tool-bindings";
import { OmpMcpProbeProcess } from "./omp/mcp-probe-process.js";
import { OmpMcpOAuthManager } from "./omp/mcp-oauth-manager.js";
import { OmpMcpOAuthProcess } from "./omp/mcp-oauth-process.js";
import { OmpSessionCredentialBroker } from "./omp/session-credential-broker.js";
import { OmpSubagentProjection } from "./omp/subagent-projection.js";
import { projectSubagentAgentState } from "./omp/subagent-agent-state.js";
import { enqueueOmpRuntimeEvent } from "./omp/runtime-event-queue";
import { createAgentStateIpc } from "./omp/agent-state-ipc.js";
import { AssistantPresentationBarrier } from "./omp/assistant-presentation-barrier.js";
import { createRuntimeProjectionRecovery } from "./omp/runtime-projection-recovery.js";
import {
  OmpAgentProjection,
  OmpConversationAdapter,
} from "./omp/agent-adapter";
import { resolveOmpRuntimeResources } from "./omp/runtime-resolver";
import { AttachmentStore } from "./attachment-store.js";
import { OmpAttachmentService } from "./attachment-service.js";
import { FolderReferenceStore } from "./folder-references.js";
import { recordModelVerificationFailure, recordModelVerificationResult } from "./diagnostics/model-verification.js";
import { FileRecognitionService } from "./file-recognition.js";
import { ManagedOmpWorktreeService } from "./managed-worktree.js";
import { openWorkspaceFile } from "./open-file.js";

const {
  notificationSmokeNative, notificationSmokeRoot, realModelSmokeRoot, browserSmokeRoot,
  credentialSmokeRoot, mcpSmokeRoot, uiParityProfile, uiParitySmokeRoot,
  diagnosticsDesktopMode, diagnosticsWorkflowSmokeMode,
  chatSmokeRoot,
  isSmokeTest,
} = desktopStartupProfile;
let smokeRuntime: SmokeRuntime | undefined;
const desktopStartedAt = new Date().toISOString();
const diagnosticsAppBootId = randomUUID();
const desktopEvidence = new DesktopEvidenceCoordinator(userDataDirectory(), diagnosticsAppBootId,
  () => diagnosticsService?.recorder, () => getDoctorService());
const desktopLog = desktopEvidence.log;
const desktopShutdown = new DesktopShutdown(desktopLog);

let mainWindow: BrowserWindow | null = null;
let debugTraceWindow: BrowserWindow | null = null;
const assistantPresentationBarrier = new AssistantPresentationBarrier(() => mainWindow);
const debugPanelEnabled = !app.isPackaged || __BOSAGENT_DEBUG_PANEL__;
let diagnosticsService: DiagnosticsService | undefined;
let diagnosticsAdapter: OmpDiagnosticsAdapter | undefined;
let hostDiagnostics: HostDiagnosticsAdapter | undefined;
const ipcMain = createObservedIpc(electronIpcMain, { appBootId: diagnosticsAppBootId, host: () => hostDiagnostics });
const approvalDiagnostics = new ApprovalDiagnostics(() => hostDiagnostics);
const runtimeProgress = new RuntimeProgressDiagnostics(() => diagnosticsService?.recorder);
let diagnosticsAttempted = false;
let diagnosticsWriterReady = false;
let doctorService: DoctorService | undefined;
let diagnosticsRuntimeRef: string | null = null;
let diagnosticsResourceDirectory: string | undefined;
let diagnosticsBunPath: string | undefined;
let eventQueueReference = 0;

function diagnosticEventScope(event: BosagentRuntimeEvent): DiagnosticsScope {
  const origin = event.origin, source = origin?.source;
  return {
    sessionId: diagnosticsSessionReference(event.sessionId),
    ...(origin?.inputSeq === undefined ? {} : { inputSeq: origin.inputSeq }),
    ...(origin?.processGeneration ? { processGeneration: diagnosticsReference("process", origin.processGeneration) } : {}),
    ...(source?.runId ? { runId: diagnosticsRunReference(source.runId) } : {}),
    ...(source?.rpcId && origin?.processGeneration ? { commandId: diagnosticsRpcReference(source.rpcId, origin.processGeneration) } : {}),
    ...(source?.hostOperationId ? { hostOperationId: diagnosticsOperationReference(source.hostOperationId) } : {}),
  };
}

const recordHostFailure = hostBoundaryRecorder(() => hostDiagnostics);

async function resolveObservedRuntime(resourcesPath = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), "build")) {
  const operationId = randomUUID();
  const runtime = await resolveOmpRuntimeResources(resourcesPath, process.platform, process.arch, {
    operationId,
    observer: observation => hostDiagnostics?.recordResolver({ hostOperationId: operationId }, observation),
  });
  diagnosticsResourceDirectory = runtime.runtimeDirectory;
  diagnosticsBunPath = runtime.bunPath;
  getOmpDiagnostics(`omp-${runtime.manifest.omp.version}-bun-${runtime.manifest.omp.bunVersion}`);
  return runtime;
}

function createObservedModelGateway(): OmpModelGateway {
  return new OmpModelGateway({
    resolveTarget: resolveModelGatewayTarget,
    observer: ({ sessionRef, ...fields }) => hostDiagnostics?.recordGateway(
      { sessionId: sessionRef, hostOperationId: fields.hostOperationId }, fields,
    ),
  });
}
let doctorWorkflowService: DoctorWorkflowService | undefined;
let doctorAgentService: DoctorAgentService | undefined;
let doctorModelGateway: OmpModelGateway | undefined;
let diagnosticsUiReader: DiagnosticsUiReader | undefined;
let doctorAgentCommandBusy = false;
const diagnosticsPublications = new DiagnosticsPublications(diagnosticsAppBootId, () => diagnosticsService?.recorder);
function rendererOwner(contents: Electron.WebContents, frame = contents.mainFrame) {
  return { senderId: contents.id, frameId: `${frame.processId}:${frame.routingId}` };
}
function preparePublication(state: AgentState): string | undefined {
  return mainWindow && !mainWindow.isDestroyed() ? diagnosticsPublications.prepare(rendererOwner(mainWindow.webContents), state) : undefined;
}
async function getDiagnosticsUiReader(): Promise<DiagnosticsUiReader> {
  if (!diagnosticsService) throw new Error("BOSAGENT_DIAGNOSTICS_UNAVAILABLE");
  await diagnosticsService.ready();
  return diagnosticsUiReader ??= new DiagnosticsUiReader({
    root: join(userDataDirectory(), "host", "diagnostics-v1"),
    workerUrl: new URL("./diagnostics-reader.js", import.meta.url), service: diagnosticsService,
  });
}
async function readDoctorReport(caseId: string): Promise<DoctorAgentReportReadResult> {
  try {
    const snapshot = await getDoctorService().read({ action: "snapshot" });
    const item = snapshot.type === "snapshot" ? snapshot.snapshot.cases.find(value => value.id === caseId) : null;
    if (!item || Date.now() - item.createdAt > 30 * 86400_000) return { type: "report", caseId, report: null, issue: "missing" };
    const report = await getDoctorAgentService().readTriageReport(caseId);
    return { type: "report", caseId, report, issue: report ? null : "missing" };
  } catch { return { type: "report", caseId, report: null, issue: "unavailable" }; }
}

async function resolveModelGatewayTarget(selection: OmpModelSelection) {
  if (diagnosticsWorkflowSmokeMode === "triage" && smokeRuntime?.diagnosticsWorkflow) {
    return smokeRuntime.diagnosticsWorkflow.target(selection);
  }
  return resolveConfiguredModelTarget(selection, getCustomOpenAiCompatibleService);
}

async function resolveDoctorModel(selection: OmpModelSelection): Promise<ResolvedDoctorModel> {
  if (diagnosticsWorkflowSmokeMode === "triage" && smokeRuntime?.diagnosticsWorkflow) {
    return smokeRuntime.diagnosticsWorkflow.resolveModel(selection);
  }
  const oauth = selection.provider === "xai-oauth" || await (await getOAuthManager()).ownsCredential(selection.provider);
  if (oauth) return { isOAuth: true, recipient: selection.provider, payer: "selected credential" };
  if (!runtimeDesktopProjection) throw new DoctorWorkflowError("unavailable");
  const config = await runtimeDesktopProjection.modelConfig(await configuredProviders());
  if (!config.models.some(model => model.provider === selection.provider && model.id === selection.modelId))
    throw new DoctorWorkflowError("missing");
  const custom = selection.provider.startsWith("bosagent-custom-")
    ? await (await getCustomOpenAiCompatibleService()).resolveChatModelDefinition(selection.provider, selection.modelId) : undefined;
  const credential = await (await getCredentialStore()).get(custom ? `custom.${selection.provider}` : selection.provider);
  if (!credential) throw new DoctorWorkflowError("unauthorized");
  const target = custom ?? await resolveModelGatewayTarget(selection);
  return { isOAuth: false, target, environment: { BOSAGENT_DOCTOR_MODEL_CREDENTIAL: credential },
    recipient: target.baseUrl, payer: "selected credential", ...(custom ? { customModelDefinition: custom } : {}) };
}

function getDoctorAgentService(): DoctorAgentService {
  doctorModelGateway ??= createObservedModelGateway();
  doctorAgentService ??= new DoctorAgentService({
    root: join(userDataDirectory(), "host", "doctor-agent-v1"),
    modelGateway: doctorModelGateway,
    resolveModel: resolveDoctorModel,
    resolveRuntime: async () => {
      const runtime = await resolveObservedRuntime();
      return { bunPath: runtime.bunPath, ompCliPath: runtime.ompCliPath, bundledRuntimeDirectory: runtime.runtimeDirectory,
        doctorExtensionPath: join(runtime.runtimeDirectory, "scripts", "omp-doctor-extension.ts"),
        gatewayExtensionPath: join(runtime.runtimeDirectory, "scripts", "omp-model-gateway-extension.ts") };
    },
    onChanged: () => {
      if (mainWindow && !mainWindow.isDestroyed())
        mainWindow.webContents.send(IPC_CHANNELS.event, { type: "doctorChanged" });
    },
  });
  return doctorAgentService;
}

function getDoctorWorkflowService(): DoctorWorkflowService {
  doctorWorkflowService ??= new DoctorWorkflowService({
    root: join(desktopEvidence.store.root, "staging", "doctor"),
    privateRoot: userDataDirectory(),
    workerUrl: new URL("./doctor-evidence.js", import.meta.url),
    saveFile: createAtomicEvidenceSave(entry => {
      const root = join(desktopEvidence.store.root, "staging", "doctor");
      return utilityProcess.fork(entry, [], { cwd: root, serviceName: "Bosagent diagnostic export", env: {
        PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "C", LC_ALL: "C",
        HOME: root, USERPROFILE: root, XDG_CONFIG_HOME: join(root, "config"),
        XDG_CACHE_HOME: join(root, "cache"), XDG_DATA_HOME: join(root, "data"),
        XDG_STATE_HOME: join(root, "state"), TMPDIR: root, TMP: root, TEMP: root,
      } });
    }, fileURLToPath(new URL("./diagnostics-atomic-save.js", import.meta.url))),
    sopText: diagnosticsSopText,
    safeReadRuntime: async () => {
      if (!diagnosticsBunPath || !diagnosticsResourceDirectory)
        await resolveObservedRuntime();
      if (!diagnosticsBunPath || !diagnosticsResourceDirectory) throw new DoctorWorkflowError("unavailable");
      return { executable: diagnosticsBunPath, helperPath: join(diagnosticsResourceDirectory, "scripts", "diagnostics-safe-read.mjs"),
        runtime: "bun", temporaryRoot: join(desktopEvidence.store.root, "staging", "doctor") };
    },
    readTriage: async caseId => {
      const result = await readDoctorReport(caseId), report = result.report;
      if (!report) return null;
      return { inputEvidenceId: report.evidenceId, report: {
        reportId: report.reportId, investigator: "independent-doctor-agent", generatedAt: report.generatedAt,
        summary: report.summary, hypotheses: report.hypotheses, excludedHypotheses: report.excluded,
        evidenceReferences: report.evidenceRefs, missingEvidence: report.gaps, nextSteps: report.nextSteps,
        ...(report.evidenceRequest ? { evidenceRequest: { caseId, ...report.evidenceRequest } } : {}),
        operationLog: report.operationLog, costUsage: {
          calls: report.usage.requestsMade, ...(report.usage.estimatedCost ? { estimatedCost: report.usage.estimatedCost } : {}),
          inputBytes: report.usage.inputBytesSent, durationMs: report.usage.durationMs, isEstimated: report.usage.isEstimated,
        },
      } };
    },
    sample: async item => {
      const timestamp = Date.now();
      if (item.target.kind === "session" && ompSessionHost) {
        const sample = await ompSessionHost.sampleDiagnostics(item.target.sessionId);
        return { snapshots: [{ name: "host-runtime", timestamp, data: {
          status: sample.status, processState: sample.isExited ? "exited" : sample.isStopping ? "stopping" : sample.isReady ? "ready" : "not-ready",
          metrics: { isReady: sample.isReady, isStopping: sample.isStopping, isExited: sample.isExited,
            activeUiRequestsCount: sample.activeUiRequestsCount,
            ...(sample.registeredToolsCount === undefined ? {} : { registeredToolsCount: sample.registeredToolsCount }),
            ...(sample.totalMessagesCount === undefined ? {} : { totalMessagesCount: sample.totalMessagesCount }),
            ...(sample.subagentsCount === undefined ? {} : { subagentsCount: sample.subagentsCount }),
          },
        } }], issues: sample.issues ?? [] };
      }
      return { snapshots: [{ name: "host-runtime", timestamp, data: {
        windowCount: BrowserWindow.getAllWindows().length, processState: ompSessionHost ? "started" : "not-started",
      } }], issues: item.target.kind === "session" ? ["runtime_not_started"] : [] };
    },
    readCase: caseId => getDoctorService().getCase(caseId),
    read: request => getDoctorService().read(request),
    resolveDiagnosticSources: async item => {
      const paths = resolveOmpDataPaths(userDataDirectory());
      const nativeIssues: string[] = [];
      let resources: { sessionRef: string; directory: string }[] = [];
      if (runtimeDesktopProjection) {
        try {
          const targetSessionId = item.target.kind === "session" ? item.target.sessionId : null;
          const records = targetSessionId
            ? [await runtimeDesktopProjection.index.get(targetSessionId)].filter(record => record !== undefined)
            : (await runtimeDesktopProjection.index.list()).filter(record => Date.parse(record.createdAt) <= item.createdAt).slice(0, 4);
          resources = records.map(record => ({ sessionRef: diagnosticsSessionReference(record.sessionId), directory: join(paths.sessionRoot, record.sessionId) }));
          if (!targetSessionId) nativeIssues.push("native_sessions_are_candidates");
          if (targetSessionId && !resources.length) nativeIssues.push("native_session_missing");
        } catch { nativeIssues.push("native_index_unavailable"); }
      } else nativeIssues.push("native_index_unavailable");
      const { from, to } = diagnosticTimeWindow(item.createdAt, doctorFaultTime(item));
      let history: DoctorDiagnosticContext['history'];
      try {
        const reader = await getDiagnosticsUiReader();
        history = await readDoctorDiagnosticHistory(request => reader.read(request), item, from, to);
      } catch { history = { boots: [], issues: ["history_unavailable"] }; }
      return { from, to, resources, logsDirectory: paths.ompLogDirectory,
        sdkLogRoot: paths.userDataRoot, nativeIssues, history, desktop: await desktopEvidence.sources(item) };
    },
    resolveNative: async (grant) => {
      if (!runtimeDesktopProjection) throw new DoctorWorkflowError("unavailable");
      const paths = await createOmpDataPaths(userDataDirectory());
      const resources = [];
      for (const sessionId of grant.sessionIds) {
        const record = await runtimeDesktopProjection.index.get(sessionId);
        if (!record) throw new DoctorWorkflowError("missing");
        resources.push({ sessionRef: diagnosticsSessionReference(sessionId), directory: join(paths.sessionRoot, sessionId) });
      }
      return resources;
    },
    chooseFiles: async () => {
      if (diagnosticsWorkflowSmokeMode && smokeRuntime?.diagnosticsWorkflow) {
        return smokeRuntime.diagnosticsWorkflow.dialogs.chooseFiles();
      }
      if (!mainWindow || mainWindow.isDestroyed()) throw new DoctorWorkflowError("unavailable");
      const result = await dialog.showOpenDialog(mainWindow, {
        properties: ["openFile", "multiSelections"],
      });
      return result.canceled ? [] : result.filePaths;
    },
    chooseSavePath: async (defaultPath) => {
      if (diagnosticsWorkflowSmokeMode && smokeRuntime?.diagnosticsWorkflow) {
        return smokeRuntime.diagnosticsWorkflow.dialogs.chooseSavePath();
      }
      if (!mainWindow || mainWindow.isDestroyed()) throw new DoctorWorkflowError("unavailable");
      const result = await dialog.showSaveDialog(mainWindow, {
        defaultPath, filters: [{ name: "ZIP", extensions: ["zip"] }],
        properties: ["createDirectory", "showOverwriteConfirmation"],
      });
      return result.canceled ? null : result.filePath ?? null;
    },
    reveal: path => shell.showItemInFolder(path),
    onEvidenceRevoked: async (evidenceId) => {
      const task = doctorAgentService?.getProjection();
      if (task?.taskId && task.grant?.evidenceId === evidenceId &&
          (task.status === "running" || task.status === "awaiting_consent"))
        await doctorAgentService?.cancelTriage(task.taskId, task.generation);
    },
    onChanged: () => {
      if (mainWindow && !mainWindow.isDestroyed())
        mainWindow.webContents.send(IPC_CHANNELS.event, { type: "doctorChanged" });
    },
  });
  return doctorWorkflowService;
}

function getDoctorService(): DoctorService {
  doctorService ??= new DoctorService({
    root: join(userDataDirectory(), "host", "doctor-v1"),
    diagnosticsRoot: join(userDataDirectory(), "host", "diagnostics-v1"),
    readerWorkerUrl: new URL("./diagnostics-reader.js", import.meta.url),
    context: () => ({ appBootId: diagnosticsAppBootId, buildRef: `app-${app.getVersion()}`,
      runtimeRef: diagnosticsRuntimeRef, service: diagnosticsService }),
    resolveFailure: async ref => resolveDoctorFailureReference(request => getDiagnosticsUiReader().then(reader => reader.read(request)), ref),
    resolveTarget: async (target) => {
      if (target.kind === "application") return { sessionRef: null };
      if (!runtimeDesktopProjection || !await runtimeDesktopProjection.index.get(target.sessionId))
        throw new DoctorOperationError("missing");
      const objects = target.objects?.length ? resolveDoctorObjects(target.objects, {
        state: desktopAgentProjection.state(target.sessionId),
        historyReferences: (kind, ids) => runtimeDesktopProjection?.diagnosticHistoryReferences(target.sessionId, kind, ids) ?? null,
        nativeReferences: (kind, ids) => diagnosticsAdapter?.getFeedbackReferences(target.sessionId, kind, ids) ?? null,
        runReference: diagnosticsRunReference,
      }) : undefined;
      return { sessionRef: diagnosticsSessionReference(target.sessionId), ...(objects ? { objects } : {}) };
    },
    onChanged: () => {
      // An observer cannot turn a committed local case into a failed command.
      try {
        if (mainWindow && !mainWindow.isDestroyed())
          mainWindow.webContents.send(IPC_CHANNELS.event, { type: "doctorChanged" });
      } catch { /* A closing Renderer can retrieve the authoritative snapshot on reopen. */ }
    },
  });
  return doctorService;
}

function getOmpDiagnostics(runtimeRef: string): OmpDiagnosticsAdapter | undefined {
  if (diagnosticsDesktopMode === "off") return undefined;
  if (runtimeRef !== "runtime-unverified") diagnosticsRuntimeRef = runtimeRef;
  if (diagnosticsAttempted) {
    if (runtimeRef !== "runtime-unverified") diagnosticsService?.recorder.setVerifiedRuntimeReference(runtimeRef);
    return diagnosticsAdapter;
  }
  diagnosticsAttempted = true;
  try {
    diagnosticsService = new DiagnosticsService({
      root: join(userDataDirectory(), "host", "diagnostics-v1"),
      workerUrl: new URL("./diagnostics-writer.js", import.meta.url),
      appBootId: diagnosticsAppBootId, buildRef: `app-${app.getVersion()}`, runtimeRef,
    });
    diagnosticsAdapter = new OmpDiagnosticsAdapter(diagnosticsService.recorder);
    hostDiagnostics = new HostDiagnosticsAdapter(diagnosticsService.recorder);
    void diagnosticsService.ready().then(() => { diagnosticsWriterReady = true; }).catch(() => {
      process.stderr.write("BOSAGENT_DIAGNOSTICS_WRITER_UNAVAILABLE\n");
    });
  } catch {
    process.stderr.write("BOSAGENT_DIAGNOSTICS_START_UNAVAILABLE\n");
  }
  return diagnosticsAdapter;
}


const agentStateIpc = createAgentStateIpc({
  window: () => mainWindow,
  states: () => desktopAgentProjection.allStates(),
  publication: preparePublication,
  present: state => {
    const decorated = runtimeSubagents?.decorate(state) ?? state;
    return runtimeBrowser?.presentAgent(decorated) ?? decorated;
  },
});
const desktopAgentProjection = new OmpAgentProjection((state) => {
  if (state.sessionId && !state.busy)
    runtimeDesktopProjection?.clearActivePermissions(state.sessionId);
  if (mainWindow && !mainWindow.isDestroyed()) {
    agentStateIpc.offer(state);
    if (state.sessionId)
      for (const child of runtimeSubagents?.childStates(state.sessionId, id => desktopAgentProjection.state(id)) ?? [])
        agentStateIpc.offer(child);
  }
});
let runtimeBrowser: BrowserService | undefined;
/** Phase-1/2 desktop backend; chosen once at assembly, never per request. */
let runtimeCua: CuaBackend | undefined;
let runtimeSubagents: OmpSubagentProjection | undefined;
const childApprovalTools = new Map<string, ToolCard>();
let ompSessionHost: OmpSessionHost | undefined;
let ompSessionHostPromise: Promise<OmpSessionHost> | undefined;
let runtimeDesktopProjection: OmpDesktopProjection | undefined;
let runtimeKeepAwake: KeepAwakeService | undefined;
let runtimeConversationAdapter: OmpConversationAdapter | undefined;
let runtimeNotifications: NotificationService | undefined;
let runtimeScheduledTasks: ScheduledTaskService | undefined;
let runtimeScheduledTools: ScheduledToolBridge | undefined;
let runtimeMcpCreate: McpCreateBridge | undefined;
let runtimeSkills: Awaited<ReturnType<typeof createSkillIntegration>> | undefined;
let runtimeMcpCapabilities: OmpCapabilitiesAdapter | undefined;
let runtimeProjectRename: ProjectRenameBridge | undefined;
let runtimeScopedCommand: Awaited<ReturnType<typeof startScopedCommandBridge>>;
let runtimeFigma: Awaited<ReturnType<typeof createFigmaIntegration>> | undefined;
let respondToDesktopApproval: ReturnType<typeof createDesktopApprovalResponder> | undefined;
const scopedWriteReviewReceipts = new ScopedWriteReviewReceipts();
const runtimeEventQueues = new Map<string, Promise<void>>();
const interruptFailedRuntimeProjection = createRuntimeProjectionRecovery({
  stopSession: async (sessionId) => (await getOmpSessionHost()).stopSession(sessionId),
  clearApprovals: (sessionId) => {
    for (const key of childApprovalTools.keys())
      if (key.startsWith(sessionId + "/")) childApprovalTools.delete(key);
  },
  interruptSubagents: (sessionId) => runtimeSubagents?.interrupt(sessionId),
  projectInterrupted: (sessionId) => desktopAgentProjection.ingest({
    sessionId,
    type: "runtime.status",
    status: "interrupted",
  }),
});
let credentialStorePromise: Promise<CredentialStore> | undefined;
let localSecretStorePromise: Promise<LocalSecretStore> | undefined;
let customOpenAiCompatibleServicePromise:
  | Promise<CustomOpenAiCompatibleService>
  | undefined;
let oauthManagerPromise: Promise<OmpOAuthManager> | undefined;
let mcpProbePromise: Promise<OmpMcpProbeProcess> | undefined;
let mcpOAuthPromise: Promise<OmpMcpOAuthManager> | undefined;
let mcpOAuthProcessPromise: Promise<OmpMcpOAuthProcess> | undefined;
const sessionCredentials = new OmpSessionCredentialBroker({
  snapshot: async (name, url, refresh) =>
    (await getMcpOAuth()).snapshot(name, url, refresh),
});
function getCredentialStore(): Promise<CredentialStore> {
  credentialStorePromise ??= getLocalSecretStore().then(secrets => new CredentialStore(secrets));
  return credentialStorePromise;
}

function getLocalSecretStore(): Promise<LocalSecretStore> {
  localSecretStorePromise ??= createOmpDataPaths(userDataDirectory()).then(paths => {
    const identityRef = createHash("sha256").update(app.getName() + "\0" + app.getPath("exe")).digest("hex");
    return createLocalSecretStore(join(paths.hostRoot, "secrets-v1"), fact => hostDiagnostics?.recordCredentialStorage({
      ...fact, operationId: randomUUID(), outcome: "failed", packaged: app.isPackaged, identityRef,
    }));
  });
  return localSecretStorePromise;
}

function getMcpProbe(): Promise<OmpMcpProbeProcess> {
  mcpProbePromise ??= (async () => {
    const paths = await createOmpDataPaths(userDataDirectory());
    const runtime = await resolveObservedRuntime();
    const helperPath = join(
      runtime.runtimeDirectory,
      "scripts",
      "omp-mcp-probe.ts",
    );
    if (!runtime.resourcePaths.includes(helperPath))
      throw new Error("MCP 测试运行资源未准备，请重新准备应用运行依赖。");
    return new OmpMcpProbeProcess({
      bunPath: runtime.bunPath,
      helperPath,
      cwd: paths.ompConfigDirectory,
    });
  })();
  return mcpProbePromise;
}

function getMcpOAuthProcess(): Promise<OmpMcpOAuthProcess> {
  mcpOAuthProcessPromise ??= (async () => {
    const paths = await createOmpDataPaths(userDataDirectory());
    const runtime = await resolveObservedRuntime();
    const helperPath = join(
      runtime.runtimeDirectory,
      "scripts",
      "omp-mcp-oauth.ts",
    );
    if (!runtime.resourcePaths.includes(helperPath))
      throw new Error("MCP OAuth 运行资源未准备。");
    const cwd = join(paths.ompConfigDirectory, "oauth", "mcp");
    await mkdir(cwd, { recursive: true, mode: 0o700 });
    return new OmpMcpOAuthProcess({
      bunPath: runtime.bunPath,
      helperPath,
      cwd,
    });
  })();
  return mcpOAuthProcessPromise;
}
function getMcpOAuth(): Promise<OmpMcpOAuthManager> {
  mcpOAuthPromise ??= (async () => {
    const paths = await createOmpDataPaths(userDataDirectory());
    return new OmpMcpOAuthManager({
      credentials: await getCredentialStore(),
      run: async (command, signal, onAuth) =>
        (await getMcpOAuthProcess()).run(command, signal, onAuth),
      openExternal: (url) =>
        mcpSmokeRoot && smokeRuntime?.completeMcpOAuthBrowser
          ? smokeRuntime.completeMcpOAuthBrowser(url)
          : shell.openExternal(url),
      isCurrent: async (name, url) => {
        try {
          const config = JSON.parse(
            await readFile(join(paths.ompConfigDirectory, "mcp.json"), "utf8"),
          );
          return (
            config.mcpServers?.[name]?.url === url &&
            config.mcpServers?.[name]?.auth?.type === "oauth"
          );
        } catch {
          return false;
        }
      },
      changed: async () => {
        for (const session of (await ompSessionHost?.listSessions()) ?? [])
          await ompSessionHost?.stopSession(session.sessionId);
      },
    });
  })();
  return mcpOAuthPromise;
}

function getOAuthManager(): Promise<OmpOAuthManager> {
  oauthManagerPromise ??= (async () => {
    const paths = await createOmpDataPaths(userDataDirectory());
    const manager = new OmpOAuthManager({
      vault: new OmpOAuthVault(await getLocalSecretStore()),
      observeLogin: ({ operationId, outcome, ...fact }) => {
        desktopLog?.record("oauth.login", { operationId, outcome, ...fact }, outcome === "failed" ? "error" : "info");
        if (outcome !== "cancelled") hostDiagnostics?.recordAuthModel({ hostOperationId: operationId }, {
          hostOperationId: operationId, authRoute: "oauth", action: "bind", outcome,
        });
      },
      createProcess: async (provider, entry, commit, signal) => {
        const runtime = await resolveObservedRuntime();
        const helperPath = join(
          runtime.runtimeDirectory,
          "scripts",
          "omp-oauth-helper.ts",
        );
        if (!runtime.resourcePaths.includes(helperPath))
          throw new Error("OAuth 运行资源未准备，请重新准备应用运行依赖。");
        const cwd = join(paths.ompConfigDirectory, "oauth", provider);
        await mkdir(cwd, { recursive: true, mode: 0o700 });
        const helperProcess = new OmpOAuthProcess({
          bunPath: runtime.bunPath,
          helperPath,
          cwd,
          commit,
        });
        await helperProcess.start(
          provider,
          entry.credential,
          entry.revision,
          signal,
        );
        return helperProcess;
      },
      openExternal: (url) => shell.openExternal(url),
      saveModels: async (provider, models, activate) => {
        if (!runtimeDesktopProjection)
          throw new Error("模型设置尚未准备完成。");
        const previous = await runtimeDesktopProjection.authCatalog(provider);
        const selected =
          previous.selectedModel &&
          models.some((model) => model.id === previous.selectedModel)
            ? previous.selectedModel
            : (models[0]?.id ?? null);
        await runtimeDesktopProjection.saveAuthCatalog(
          provider,
          models,
          selected,
          activate,
        );
      },
      getModels: async (provider) =>
        (await runtimeDesktopProjection?.authCatalog(provider))?.models ?? [],
      onRevoke: async (provider) => {
        await ompSessionHost?.stopProviderSessions(provider, "oauth");
      },
    });
    manager.subscribe(() => {
      void getAuthAdapter()
        .then((adapter) => adapter.execute({ action: "list" }))
        .then((snapshot) => {
          if (mainWindow && !mainWindow.isDestroyed())
            mainWindow.webContents.send(IPC_CHANNELS.event, {
              type: "auth",
              snapshot,
            });
        })
        .catch(() => undefined);
    });
    return manager;
  })();
  return oauthManagerPromise;
}

async function configuredProviders(): Promise<string[]> {
  if (diagnosticsWorkflowSmokeMode === "triage" && smokeRuntime?.diagnosticsWorkflow) {
    return smokeRuntime.diagnosticsWorkflow.configuredProviders();
  }
  return listConfiguredProviders(await getCredentialStore(), await getOAuthManager());
}

const connectionVerifier = new ModelConnectionVerifier(
  {
    ...(credentialSmokeRoot
      ? {
          fetch: (...args) => smokeRuntime!.credentialVerificationFetch!(...args),
        }
      : {}),
    observeFailure: failure => recordModelVerificationFailure(failure, hostDiagnostics),
    observeResult: result => recordModelVerificationResult(result, desktopLog, app.isPackaged) },
);
async function getAuthAdapter(): Promise<OmpAuthAdapter> {
  const desktopProjection = runtimeDesktopProjection;
  if (!desktopProjection) throw new Error("认证设置尚未准备完成。");
  return new OmpAuthAdapter({
    connectionVerifier,
    modelDiagnostics: { host: hostDiagnostics, log: desktopLog, packaged: app.isPackaged },
    credentials: await getCredentialStore(),
    oauth: await getOAuthManager(),
    canMutate: () => !runtimeConversationAdapter || runtimeConversationAdapter.blockingWork(false).length === 0,
    mutate: (provider, task) => {
      if (!runtimeConversationAdapter)
        throw new Error("认证设置尚未准备完成。");
      return runtimeConversationAdapter.runConfigurationOperation(async () => {
        if (provider) await ompSessionHost?.stopProviderSessions(provider);
        const doctorTask = doctorAgentService?.getProjection();
        if (doctorTask?.taskId && (!provider || doctorTask.grant?.modelSelection.provider === provider))
          await doctorAgentService?.cancelTriage(doctorTask.taskId, doctorTask.generation);
        return task();
      });
    },
    listCustom: async () =>
      (await getCustomOpenAiCompatibleService()).listPublic(),
    listCustomMetadata: async () => (await getCustomOpenAiCompatibleService()).listMetadata(),
    fetchOpenAiModels: async (baseUrl, apiKey, api) =>
      (credentialSmokeRoot && smokeRuntime?.createCredentialCatalogClient
        ? smokeRuntime.createCredentialCatalogClient()
        : new OpenAiCompatibleCatalogClient()
      ).fetchModels({ baseUrl, apiKey, api }),
    getCatalog: (provider) => desktopProjection.authCatalog(provider),
    saveCatalog: (...args) => desktopProjection.saveAuthCatalog(...args),
    removeCatalog: (provider) => desktopProjection.removeAuthCatalog(provider),
    removeCustom: async (provider) => {
      await (await getCustomOpenAiCompatibleService()).remove(provider);
      await desktopProjection.removeAuthCatalog(provider);
    },
    saveCustom: async (input) => {
      const saved = await (
        await getCustomOpenAiCompatibleService()
      ).saveFromOriginalUi(input);
      await desktopProjection.saveAuthCatalog(
        saved.providerId,
        saved.models,
        input.model ?? saved.models[0]?.id ?? null,
      );
    },
    fetchCustomModels: async (input) =>
      (await getCustomOpenAiCompatibleService()).fetchFromOriginalUi(input),
    refreshCustomModels: async (provider) =>
      (await (await getCustomOpenAiCompatibleService()).refresh(provider))
        .models,
  });
}

function getCustomOpenAiCompatibleService(): Promise<CustomOpenAiCompatibleService> {
  customOpenAiCompatibleServicePromise ??= (async () => {
    const paths = await createOmpDataPaths(userDataDirectory());
    const store = new CustomOpenAiCompatibleStore(paths);
    await store.initialize();
    return new CustomOpenAiCompatibleService({
      store,
      credentialStore: await getCredentialStore(),
      catalogClient:
        credentialSmokeRoot && smokeRuntime?.createCredentialCatalogClient
          ? smokeRuntime.createCredentialCatalogClient()
          : new OpenAiCompatibleCatalogClient(),
    });
  })();
  return customOpenAiCompatibleServicePromise;
}
const folderReferenceStore = new FolderReferenceStore(
  join(userDataDirectory(), "host", "folder-references"),
  () => null,
);
const attachmentService = new OmpAttachmentService(
  new AttachmentStore(join(userDataDirectory(), "host", "attachments")),
  async () => {
    if (chatSmokeRoot && smokeRuntime?.chatAttachmentPaths) {
      return smokeRuntime.chatAttachmentPaths();
    }
    if (!mainWindow) return [];
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ["openFile", "multiSelections"],
    });
    return result.canceled ? [] : result.filePaths;
  },
  new FileRecognitionService(async (bytes, mimeType) => {
    const image = nativeImage.createFromBuffer(Buffer.from(bytes));
    if (image.isEmpty()) return null;
    const size = image.getSize();
    let edge = Math.min(1600, Math.max(size.width, size.height));
    for (; edge >= 64; edge = Math.floor(edge * 0.75)) {
      const scaled = image.resize({
        width: Math.max(
          1,
          Math.round((size.width * edge) / Math.max(size.width, size.height)),
        ),
        height: Math.max(
          1,
          Math.round((size.height * edge) / Math.max(size.width, size.height)),
        ),
      });
      const encoded =
        mimeType === "image/png" ? scaled.toPNG() : scaled.toJPEG(80);
      const data = encoded.toString("base64");
      if (data.length <= 100_000)
        return {
          data,
          mimeType: mimeType === "image/png" ? "image/png" : "image/jpeg",
        };
    }
    return null;
  }),
  // Folder references stay private to this PC and this account/binding scope.
  folderReferenceStore,
);

async function getOmpSessionHost(): Promise<OmpSessionHost> {
  if (ompSessionHost) return ompSessionHost;
  const mcpCapabilities = runtimeMcpCapabilities;
  if (!mcpCapabilities) throw new Error("MCP 服务不可用");
  ompSessionHostPromise ??= (async () => {
    const paths = await createOmpDataPaths(userDataDirectory());
    const resourcesPath = app.isPackaged
      ? process.resourcesPath
      : join(app.getAppPath(), "build");
    const runtime = await resolveObservedRuntime(resourcesPath);
    const provenance = getOmpDiagnostics(`omp-${runtime.manifest.omp.version}-bun-${runtime.manifest.omp.bunVersion}`);
    const manager = new OmpProcessManager({
      hostDiagnostics,
      onDiagnosticStderr: ompStderrObserver(desktopEvidence.runtime.omp),
      runtime: {
        bunPath: runtime.bunPath,
        ompCliPath: runtime.ompCliPath,
        runtimeDirectory: runtime.runtimeDirectory,
      },
      ...desktopHostToolBindings({ figma: () => runtimeFigma?.bridge, cua: () => runtimeCua?.bridge,
        project: () => runtimeProjectRename,
        mcp: () => runtimeMcpCreate, scheduled: () => runtimeScheduledTools, skill: () => runtimeSkills?.bridge,
        scoped: () => runtimeScopedCommand }),
      openExternal: (url) => shell.openExternal(url),
      onObservation: observation => {
        runtimeConversationAdapter?.observeNativeInput(observation);
        if (!provenance) return;
        if (diagnosticsDesktopMode && smokeRuntime?.observeDesktopDiagnostics) {
          smokeRuntime.observeDesktopDiagnostics(provenance, observation);
        } else provenance.observe(observation);
      },
      onSessionExit: (sessionId, generation, expected) => {
        if (!expected || !ompSessionHost?.isApprovalMaintenance(sessionId))
          runtimeDesktopProjection?.clearSessionToolApprovals(sessionId);
        approvalDiagnostics.exited(sessionId, generation);
        runtimeProgress.sessionExited(sessionId, generation);
      },
      onStartupFailure: ({ sessionId }) => recordHostFailure(sessionId, "session_start", "outcome_unknown"),
      onAutomaticTitle: (id, title, current) => {
        void runtimeDesktopProjection?.sdkTimeline?.titles.automatic(id, title, current)
          .catch(() => recordHostFailure(id, "projection", "failed"));
      },
    });
    const credentials = await getCredentialStore();
    const usageContext = observeUsageContext(paths, manager);
    const host = new OmpSessionHost({
      paths,
      approvalReviewRuntime: runtime,
      manager,
      hostDiagnostics,
      autoTitleEnabled: () => !!runtimeDesktopProjection?.sdkTimeline,
      worktreeService: new ManagedOmpWorktreeService(
        paths.hostWorktreeDirectory,
        hostDiagnostics,
      ),
      credentialStore: credentials,
      modelGateway: createObservedModelGateway(),
      mcpConfig: mcpCapabilities,
      canAutoApproveSandboxed: async () => !(await mcpCapabilities.mcpConfig()).servers.some(server => server.enabled),
      mcpEnvironment: (sessionId, modelEnvironment) =>
        mcpCapabilities.sessionMcpEnvironment(sessionId, modelEnvironment, sessionCredentials),
      projectSourceFolders: async sessionId => await runtimeDesktopProjection?.projectSourceFolders(sessionId, true) ?? [],
      sandboxPaths: async () => {
        const { servers } = await mcpCapabilities.mcpConfig();
        return mcpSandboxPaths(servers);
      },
      sandboxMode: async (sessionId, permissionProfile) => {
        if (permissionProfile !== "default") return "read-only";
        return (await runtimeDesktopProjection?.isFullAccess(sessionId))
          ? "danger-full-access"
          : "workspace-write";
      },
      getCustomConnectionService: getCustomOpenAiCompatibleService,
      hasOAuthCredential: async (provider) =>
        (await getOAuthManager()).ownsCredential(provider),
      oauthEnvironment: async (sessionId, provider) =>
        (await getOAuthManager()).environment(sessionId, provider),
      detachOAuth: async (sessionId) => {
        await sessionCredentials.detach(sessionId);
        if (oauthManagerPromise)
          await (await oauthManagerPromise).detach(sessionId);
      },
      beforeStopSession: async (sessionId) => {
        await runtimeBrowser?.stopRun(sessionId);
      },
      onStopCleanupFailure: ({ sessionId }) => recordHostFailure(sessionId, "cleanup", "failed"),
      clearSessionToolApprovals: (sessionId) => {
        runtimeDesktopProjection?.clearSessionToolApprovals(sessionId);
      },
      expertContext: async (sessionId) => {
        const snapshot =
          await runtimeDesktopProjection?.expertSnapshot(sessionId);
        return snapshot
          ? {
              snapshot,
              skillPaths: new ExpertStore(paths.hostRoot).materializeSkills(
                snapshot,
              ),
            }
          : undefined;
      },
      skillRuntime: (id, cwd, directory, access) => {
        if (!runtimeSkills) throw new Error("Skill management is not initialized.");
        return runtimeSkills.prepareRuntime(id, cwd, directory, access);
      },
      chooseWorkspace: async () => {
        if (credentialSmokeRoot) return join(credentialSmokeRoot, "workspace");
        if (!mainWindow) return null;
        const result = await dialog.showOpenDialog(mainWindow, {
          properties: ["openDirectory", "createDirectory"],
        });
        return result.canceled ? null : (result.filePaths[0] ?? null);
      },
      authorizeWorkspace: () => true,
      onRuntimeEvent: (event) => {
        usageContext(event);
        const waitForFirstAssistantFrame = assistantPresentationBarrier.begin(event);
        const eventScope = hostDiagnostics ? diagnosticEventScope(event) : undefined;
        if (eventScope) approvalDiagnostics.observe(event, eventScope);
        const sampleOrdinaryQueue = eventScope ? runtimeProgress.observe(event, eventScope) : false;
        if (
          event.type === "runtime.settled" ||
          (event.type === "runtime.status" && event.status === "interrupted") ||
          (event.type === "runtime.prompt-result" &&
            (event.sessionSettled === true ||
              (event.status === "completed" && event.agentInvoked === false)))
        )
          runtimeDesktopProjection?.clearActivePermissions(event.sessionId);
        if (event.type === "runtime.status" && event.status === "interrupted")
          recordHostFailure(event.sessionId, "projection", event.reason === "user_stop" ? "cancelled" : "outcome_unknown",
            event.origin?.source?.runId, event.reason === "user_stop" ? "aborted" : "unknown", event.origin?.processGeneration);
        const browserArtifact =
          event.type === "runtime.tool" &&
          event.phase === "end" &&
          event.callId &&
          event.browserImages
            ? (runtimeBrowser?.captureImages(
                event.sessionId,
                event.callId,
                event.browserImages,
              ) ??
              runtimeCua?.adopt(event.sessionId, event.callId, event.browserImages) ??
              null)
            : null;
        if (
          event.type === "runtime.settled" ||
          (event.type === "runtime.status" && event.status === "interrupted")
        )
          void runtimeBrowser?.stopRun(event.sessionId).catch(() => {});
        return enqueueOmpRuntimeEvent(
          runtimeEventQueues,
          event.sessionId,
          async () => {
            if (event.type === "runtime.subagent-stream") {
              if (runtimeSubagents) projectSubagentAgentState(runtimeSubagents, desktopAgentProjection, event);
              return;
            }
            if (
              event.type === "runtime.tool" &&
              event.phase === "start" &&
              event.name === "task" &&
              event.callId
            ) {
              let objective = "OMP Task";
              try {
                const args = JSON.parse(event.args ?? "{}");
                objective =
                  typeof args.task === "string"
                    ? args.task
                    : typeof args.context === "string"
                      ? args.context
                      : objective;
              } catch {}
              await runtimeSubagents?.registerTool(
                event.sessionId,
                event.callId,
                objective,
              );
            }
            // A child approval reaches the Task projection only after Main
            // knows whether the user will see it. Policy-scoped requests are
            // answered below without a card, so publishing "waiting" first
            // made the row and the panel flash 等待确认 for a request nobody
            // could answer.
            if (event.type !== "runtime.ui-request")
              await runtimeSubagents?.ingest(event);
            if (runtimeSubagents) projectSubagentAgentState(runtimeSubagents, desktopAgentProjection, event);
            if (event.type === "runtime.ui-request" && event.nativeSubagentId) {
              const childTool = runtimeSubagents?.approvalTool(event);
              if (!childTool) {
                await host.respondUiRequest(event.sessionId, event.requestId, {
                  type: "extension_ui_response",
                  id: event.requestId,
                  cancelled: true,
                });
                return;
              }
              childApprovalTools.set(
                event.sessionId + "/" + event.requestId,
                childTool,
              );
            }
            if (event.type === "runtime.ui-cancel")
              childApprovalTools.delete(
                event.sessionId + "/" + event.requestId,
              );
            if (
              event.type === "runtime.settled" ||
              (event.type === "runtime.status" &&
                event.status === "interrupted")
            ) {
              scopedWriteReviewReceipts.clearSession(event.sessionId);
              for (const key of childApprovalTools.keys())
                if (key.startsWith(event.sessionId + "/"))
                  childApprovalTools.delete(key);
            }
            if (event.type === "runtime.tool" && event.phase === "end" && event.name === "write" && event.callId)
              scopedWriteReviewReceipts.clearCall(event.sessionId, event.callId);
            const before = desktopAgentProjection.state(event.sessionId);
            if (event.type === "runtime.tool" && event.phase === "end" &&
                (event.name === "eval" || event.name === "computer") && before.runId &&
                (!event.origin?.source?.runId || event.origin.source.runId === before.runId))
              await runtimeBrowser?.refreshComputerAfterTool(event.sessionId, before.runId).catch(() => {});
            const { auto, toolRisk, computerGrant, rejectWithoutPrompt, computerBusy, stale, reviewed, reviewNotice, validateReview, rememberReviewedWrite } = await decideRuntimeApproval({
              event, before, childApprovalTools, runtimeDesktopProjection, runtimeBrowser,
              writeReceipts: scopedWriteReviewReceipts,
              processGeneration: event.origin?.processGeneration,
              canRespond: Boolean(respondToDesktopApproval),
              review: {
                run: (tool, runId, cwd) => host.reviewApproval(event.sessionId, runId, tool, {
                  userMessages: desktopAgentProjection.approvalUserMessages(event.sessionId), assistantText: before.text,
                  recentActions: approvalRecentActions(before.tools),
                }, cwd),
                userMessages: () => desktopAgentProjection.approvalUserMessages(event.sessionId),
                current: () => desktopAgentProjection.state(event.sessionId),
                active: () => host.isActive(event.sessionId),
                stop: () => host.stopExecution(event.sessionId),
                observe: (phase, decision, failed) => {
                  if (event.type === "runtime.ui-request") approvalDiagnostics.emit(
                    approvalDiagnostics.get(event.sessionId, event.requestId, event.origin?.processGeneration),
                    decision, phase, failed ? "failed" : "succeeded");
                },
              },
            });
            if (reviewNotice) desktopAgentProjection.notice(event.sessionId, reviewNotice);
            if (stale) return;
            // Now that the decision is known, record the child approval as the
            // same wait the user can actually see (or not, when Main answered it).
            if (event.type === "runtime.ui-request")
              await runtimeSubagents?.ingest(event, {
                surfacedApproval: !auto && !rejectWithoutPrompt,
              });
            if (
              realModelSmokeRoot &&
              process.argv.includes("--real-model-scenario=permissions") &&
              event.type === "runtime.ui-request"
            ) {
              process.stdout.write(
                `BOSAGENT_REAL_MODEL_STAGE permission-native-request tool=${event.toolName ?? "none"} protected=${String(event.providerSafety)} automatic=${Boolean(auto)}\n`,
              );
            }
            if (event.type === "runtime.settled") {
              await runtimeBrowser?.waitForRunEnd(event.sessionId);
              await host.applyManagedWorktree(event.sessionId).catch(() => {
                desktopAgentProjection.notice(
                  event.sessionId,
                  "无法把隔离检出的改动合回项目目录。改动已保留，请检查项目中的冲突。",
                );
              });
            }
            if (browserArtifact)
              await runtimeDesktopProjection?.workspace({ action: "list" });
            if (event.type === "runtime.ui-request")
              approvalDiagnostics.emit(
                approvalDiagnostics.get(event.sessionId, event.requestId, event.origin?.processGeneration),
                rejectWithoutPrompt ? "auto_rejected" : auto ? "auto_approved" : "requested",
                "classified",
                "succeeded",
              );
            // Update SDK steps before ingest publishes to terminal observers.
            const state = desktopAgentProjection.ingest(
              event,
              !auto,
              browserArtifact ?? undefined,
              event.type === "runtime.ui-request"
                ? (() => {
                    const context = runtimeSubagents?.approvalContext(event);
                    return context
                      ? {
                          taskId: context.taskId,
                          workerId: context.workerId,
                          title: context.title,
                        }
                      : undefined;
                  })()
                : undefined,
              event.type === "runtime.ui-request"
                ? childApprovalTools.get(
                    event.sessionId + "/" + event.requestId,
                  )
                : undefined,
              computerGrant?.kind === "authorization"
                ? { risk: "sensitive", rememberable: false, reasonCode: "computer-authorization" }
                : toolRisk ?? undefined,
            );
            if (browserArtifact && mainWindow && !mainWindow.isDestroyed())
              mainWindow.webContents.send(IPC_CHANNELS.event, {
                type: "workspaceChanged",
                sessionId: event.sessionId,
                generation: state.generation,
              });
            if (auto) {
              const request = state.ui.at(-1)!;
              await respondToDesktopApproval!(
                event.sessionId,
                request.id,
                request.generation,
                rejectWithoutPrompt
                  ? "deny"
                  : automaticApprovalValue(Boolean(request.toolCallId)),
                reviewed ? "reviewed" : "automatic", undefined, validateReview, computerBusy,
              ).then(() => rememberReviewedWrite?.()).catch(() => desktopAgentProjection.surfaceApproval(request.id));
            }
            if (
              event.type === "runtime.tool" &&
              event.phase === "end" &&
              event.name
            ) {
              await runtimeDesktopProjection
                ?.captureAfterTool(event.sessionId, event.name)
                .catch(() => undefined);
            }
            if (
              (event.type === "runtime.settled" ||
                (event.type === "runtime.message" &&
                  event.role === "user" &&
                  event.phase === "end") ||
                // generate_image writes its toolResult before end; refresh so
                // the first finished image can render while later calls run.
                (event.type === "runtime.tool" &&
                  event.phase === "end" &&
                  event.name === "generate_image" &&
                  event.isError !== true)) &&
              mainWindow &&
              !mainWindow.isDestroyed()
            ) {
              // User messages are durable at message_end. Publish history
              // changes here instead of waiting for the whole run to settle;
              // queued follow-ups and steers are consumed while the model is
              // still running, and their replies must render after them.
              mainWindow.webContents.send(IPC_CHANNELS.event, {
                type: "workspaceChanged",
                sessionId: event.sessionId,
                generation: 0,
              });
            }
            if (waitForFirstAssistantFrame) {
              await agentStateIpc.whenSent(state);
              await assistantPresentationBarrier.waitForPaint();
            }
          },
          async () => {
            assistantPresentationBarrier.finish(event, true);
            recordHostFailure(event.sessionId, "projection", "failed", event.origin?.source?.runId, "unknown", event.origin?.processGeneration);
            await interruptFailedRuntimeProjection(event.sessionId);
          },
          eventScope ? {
            eventRef: `q-${++eventQueueReference}`,
            observer: observation => {
              if (sampleOrdinaryQueue || observation.outcome === "failed" || observation.stage === "recovered")
                hostDiagnostics?.recordEventQueue(eventScope, observation);
            },
          } : undefined,
          true,
        ).finally(() => assistantPresentationBarrier.finish(event, false));
      },
      // Original composer + vault + Ask/Plan/Agent + deny/allow passed real-model desktop acceptance.
      promptEnabled: true,
    });
    ompSessionHost = host;
    return host;
  })();
  return ompSessionHostPromise;
}

async function shutdownOmp(strict = false): Promise<void> {
  if (browserSmokeRoot) console.log("BROWSER_SHUTDOWN begin");
  await desktopShutdown.run({
    critical: {
      entrypoints: () => {
        runtimeNotifications?.dispose();
        connectionVerifier.cancel();
        runtimeScheduledTasks?.dispose();
      },
      scheduled_tasks: () => strict ? runtimeScheduledTasks?.closeForUpdate() : undefined,
      conversation: () => runtimeConversationAdapter?.flushReplyPersistence(),
      scheduled_tools: () => runtimeScheduledTools?.close(),
      mcp_create: () => runtimeMcpCreate?.close(),
      skills: () => runtimeSkills?.close(),
      figma: () => runtimeFigma?.close(),
      project_rename: () => runtimeProjectRename?.close(),
      scoped_command: () => runtimeScopedCommand?.close(),
      doctor: () => doctorService?.dispose(),
      doctor_workflow: () => doctorWorkflowService?.dispose(),
      doctor_agent: () => doctorAgentService?.dispose().finally(() => doctorModelGateway?.shutdown()),
      cua: () => runtimeCua?.dispose(),
      browser: () => runtimeBrowser?.dispose(),
      omp: () => ompSessionHost ? ompSessionHost.shutdown() : ompSessionHostPromise?.then((host) => host.shutdown()),
      oauth: () => oauthManagerPromise?.then((manager) => manager.shutdown()),
      mcp_probe: () => mcpProbePromise?.then((probe) => probe.shutdown()),
      mcp_oauth_process: () => mcpOAuthProcessPromise?.then((process) => process.shutdown()),
      mcp_oauth: () => mcpOAuthPromise?.then((manager) => manager.shutdown()),
      credentials: () => sessionCredentials.shutdown(),
    },
    diagnostics: {
      progress: () => runtimeProgress.dispose(),
      reader: () => diagnosticsUiReader?.close(),
      writer: () => diagnosticsService?.close(2000),
    },
    seal: (clean, signal) => desktopEvidence.close(clean, signal),
  }, strict);
  if (browserSmokeRoot) console.log("BROWSER_SHUTDOWN done");
}

function registerIpcHandlers(): void {
  agentStateIpc.register(electronIpcMain);
  const trustedDesktopSender = (event: Electron.IpcMainInvokeEvent) => {
    assertTrustedOmpIpcSender(event, mainWindow, "untrusted desktop sender");
  };
  ipcMain.handle(IPC_CHANNELS.startupReady, (event, ...args: unknown[]) => {
    trustedDesktopSender(event);
    if (args.length) throw new Error("Invalid startup readiness payload");
  });
  registerUsageIpc(ipcMain, trustedDesktopSender, () => resolveOmpDataPaths(userDataDirectory()),
    () => runtimeDesktopProjection?.index, () => mainWindow, getOAuthManager,
    fact => { desktopLog?.record("usage.quota.read", fact, fact.failed ? "warn" : "info"); });
  const trustedDoctorSender = (event: Electron.IpcMainInvokeEvent) => {
    assertTrustedOmpIpcSender(event, mainWindow, "untrusted Doctor sender");
  };
  ipcMain.handle(IPC_CHANNELS.diagnosticsRendererHello, (event, raw: unknown) => {
    trustedDoctorSender(event);
    diagnosticsPublications.hello(rendererOwner(event.sender, event.senderFrame!), rendererHelloSchema.parse(raw).sourceInstanceId);
  });
  ipcMain.handle(IPC_CHANNELS.diagnosticsReceipt, (event, raw: unknown) => {
    trustedDoctorSender(event);
    const value = rendererReceiptEnvelopeSchema.parse(raw);
    return diagnosticsPublications.receipt(rendererOwner(event.sender, event.senderFrame!), value.sourceInstanceId, value.receipt);
  });
  ipcMain.handle(IPC_CHANNELS.diagnosticsQueueInteraction, (event, raw: unknown) => {
    trustedDoctorSender(event);
    if (!diagnosticsService) return false;
    const value = rendererQueueInteractionEnvelopeSchema.parse(raw);
    return diagnosticsPublications.queueInteraction(
      rendererOwner(event.sender, event.senderFrame!),
      value.sourceInstanceId,
      value.observation,
    );
  });
  const trustedDiagnosticsSender = (event: Electron.IpcMainInvokeEvent) => {
    if (!debugPanelEnabled || event.senderFrame !== event.sender.mainFrame ||
        (event.sender !== mainWindow?.webContents && event.sender !== debugTraceWindow?.webContents))
      throw new Error("BOSAGENT_DIAGNOSTICS_UNAUTHORIZED");
  };
  ipcMain.handle(IPC_CHANNELS.diagnosticsRead, async (event, raw: unknown) => {
    trustedDiagnosticsSender(event);
    try { return await (await getDiagnosticsUiReader()).read(sharedDiagnosticsReadSchema.parse(raw)); }
    catch { throw new Error("BOSAGENT_DIAGNOSTICS_UNAVAILABLE"); }
  });
  ipcMain.handle(IPC_CHANNELS.diagnosticsClearSession, async (event, raw: unknown) => {
    trustedDiagnosticsSender(event);
    try {
      const result = await (await getDiagnosticsUiReader()).clearSession(diagnosticsClearSessionSchema.parse(raw));
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IPC_CHANNELS.event, { type: "doctorChanged" });
      return result;
    } catch { throw new Error("BOSAGENT_DIAGNOSTICS_UNAVAILABLE"); }
  });
  registerApplicationDiagnostics({ ipc: ipcMain, window: () => mainWindow, appBootId: diagnosticsAppBootId,
    host: () => hostDiagnostics, flush: () => diagnosticsService?.recorder.drain(1000) ?? Promise.resolve(false),
    read: async request => (await getDiagnosticsUiReader()).read(request) });
  registerDoctorIpc({ ipc: ipcMain, authorize: trustedDoctorSender, service: getDoctorService, workflow: getDoctorWorkflowService });
  ipcMain.handle(IPC_CHANNELS.doctorAgentRead, async event => {
    trustedDoctorSender(event);
    const service = getDoctorAgentService();
    await service.ready();
    return service.getProjection();
  });
  ipcMain.handle(IPC_CHANNELS.doctorAgentReportRead, async (event, raw: unknown) => {
    trustedDoctorSender(event);
    return readDoctorReport(doctorAgentReportReadSchema.parse(raw).caseId);
  });
  ipcMain.handle(IPC_CHANNELS.doctorAgentCommand, async (event, raw: unknown) => {
    trustedDoctorSender(event);
    const parsed = doctorAgentCommandSchema.safeParse(raw);
    if (!parsed.success) return { ok: false, code: "invalid" };
    let ownsCommand = false;
    try {
      const command = parsed.data, service = getDoctorAgentService();
      await service.ready();
      if (command.action === "cancel")
        return { ok: true, projection: await service.cancelTriage(command.taskId, command.generation) };
      updateAdmission.assertOpen();
      if (doctorAgentCommandBusy) throw new DoctorWorkflowError("busy");
      doctorAgentCommandBusy = true; ownsCommand = true;
      const approved = await getDoctorWorkflowService().getApprovedEvidence(command.previewId, command.authorizationRevision);
      const current = service.getProjection();
      if (command.action === "prepare") {
        if (current.taskId !== command.expectedTaskId || current.generation !== command.expectedGeneration)
          throw new DoctorWorkflowError("conflict");
        return { ok: true, projection: await service.prepareTriage({
          caseId: approved.caseId, evidenceId: approved.evidenceId, modelSelection: command.modelSelection,
          payer: command.payer, customBudget: command.budget,
        }) };
      }
      if (current.grant?.caseId !== approved.caseId || current.grant.evidenceId !== approved.evidenceId)
        throw new DoctorWorkflowError("unauthorized");
      return { ok: true, projection: await service.startTriage({
        taskId: command.taskId, generation: command.generation, evidencePath: approved.path, consentConfirmed: true,
      }) };
    } catch (error) {
      return applicationFailureResult(error, error instanceof DoctorWorkflowError ? error.code : "unavailable");
    }
    finally { if (ownsCommand) doctorAgentCommandBusy = false; }
  });
  ipcMain.handle(HEALTH_CHECK_CHANNEL, (event) => {
    assertTrustedOmpIpcSender(event, mainWindow, "untrusted health-check sender");

    return desktopHealthReplySchema.parse({
      desktop: "ok",
      omp: "not-connected",
    });
  });
}

function restoreMainWindow(activateApplication = false): void {
  if (quitLifecycle.isQuitting) return;
  if (!mainWindow || mainWindow.isDestroyed()) createWindow();
  const window = mainWindow;
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  if (activateApplication && process.platform === "darwin") app.focus({ steal: true });
  window.focus();
}

const rendererEntry = {
  rendererUrl: process.env.ELECTRON_RENDERER_URL,
  rendererFile: join(app.getAppPath(), "out/renderer/index.html"),
  readOnboarding: async () => runtimeDesktopProjection!.onboardingState(),
};

function openMainWindow(onInitialLoad?: () => void): void {
  createWindow(onInitialLoad).once("ready-to-show", () =>
    setSingleInstanceActivation(() => restoreMainWindow(true)));
  app.on("activate", () => restoreMainWindow());
}

function createWindow(onInitialLoad?: () => void): BrowserWindow {
  const preloadPath = fileURLToPath(
    new URL("../preload/index.cjs", import.meta.url),
  );
  const windowSizePath = join(userDataDirectory(), "host", "window-size.json");
  const savedWindowSize = isSmokeTest ? null : readWindowSize(windowSizePath);
  mainWindow = new BrowserWindow({
    width: savedWindowSize?.width ?? 1260,
    height: savedWindowSize?.height ?? 800,
    minWidth: 760,
    minHeight: 560,
    show: !isSmokeTest,
    title: "Bosagent",
    ...mainWindowTitleBar(),
    vibrancy: process.platform === "darwin" ? "sidebar" : undefined,
    backgroundColor:
      WINDOW_BACKGROUNDS[nativeTheme.shouldUseDarkColors ? "dark" : "light"],
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  installNavigationMaterial(mainWindow);
  const ownedWindow = mainWindow;
  desktopEvidence.runtime.attach(ownedWindow);
  if (!isSmokeTest) persistWindowSize(ownedWindow, windowSizePath);
  agentStateIpc.attach(ownedWindow);
  let showOnReady = !isSmokeTest;

  const windowPresenceChanged = () =>
    runtimeNotifications?.onWindowStateChanged();
  mainWindow.on("focus", windowPresenceChanged);
  mainWindow.on("blur", windowPresenceChanged);
  mainWindow.on("show", windowPresenceChanged);
  mainWindow.on("hide", windowPresenceChanged);
  mainWindow.on("minimize", windowPresenceChanged);
  mainWindow.on("restore", windowPresenceChanged);
  mainWindow.webContents.on("did-start-loading", () =>
    runtimeNotifications?.rendererUnavailable(),
  );
  mainWindow.on("closed", () => runtimeNotifications?.rendererUnavailable());
  mainWindow.on("close", (event) => {
    if (!quitLifecycle.closeWindow(event, () => {
      showOnReady = false;
      ownedWindow.hide();
    })) return;
    void runtimeBrowser?.closeWindow().catch(() => {
      console.error("BOSAGENT_BROWSER_WINDOW_CLEANUP_FAILED");
    });
  });
  ownedWindow.webContents.on("did-start-loading", () =>
    connectionVerifier.cancel(),
  );
  ownedWindow.once("closed", () => {
    connectionVerifier.cancel();
    if (mainWindow === ownedWindow) mainWindow = null;
  });
  mainWindow.once("ready-to-show", () => {
    if (showOnReady) ownedWindow.show();
  });
  ownedWindow.webContents.on("did-finish-load", function onRendererLoaded() {
    // The startup smoke initializes its recorder on an empty test document.
    if (ownedWindow.webContents.getURL() === "about:blank") return;
    ownedWindow.webContents.removeListener("did-finish-load", onRendererLoaded);
    onInitialLoad?.();
    smokeRuntime?.runOnRendererLoaded(ownedWindow, {
      getMainWindow: () => mainWindow,
      preloadPath,
      diagnosticsAppBootId,
      businessHostStarted: () => Boolean(ompSessionHost),
      getDiagnosticsService: () => diagnosticsService,
      getDiagnosticsAdapter: () => diagnosticsAdapter,
      ensureDoctorDiagnostics: async () => {
        const runtime = await resolveObservedRuntime();
        getOmpDiagnostics(
          `omp-${runtime.manifest.omp.version}-bun-${runtime.manifest.omp.bunVersion}`,
        );
        if (!diagnosticsService) {
          throw new Error("synthetic diagnostics writer unavailable");
        }
        await diagnosticsService.ready();
        return diagnosticsService;
      },
      getDoctorWorkflowService,
      getDoctorAgentService,
      getNotificationService: () => runtimeNotifications,
      desktopAgentProjection,
      getScheduledTaskService: () => runtimeScheduledTasks,
      getBrowserService: () => runtimeBrowser,
      getCredentialStore,
      stopSession: async (id) => {
        await ompSessionHost?.stopSession(id);
      },
      shutdown: () => shutdownOmp(),
    });
  });

  const loaded = (async () => {
    if (uiParityProfile === "welcome" && smokeRuntime)
      await smokeRuntime.installStartupLoadingTrace(ownedWindow);
    await loadRendererEntry(ownedWindow, rendererEntry);
  })();
  void loaded.catch((error) => {
    process.stderr.write(
      `Bosagent renderer failed to load: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    if (isSmokeTest) app.exit(1);
  });
  return ownedWindow;
}

function focusExistingDebugTraceWindow(): boolean {
  if (!debugPanelEnabled) return false;
  if (debugTraceWindow && !debugTraceWindow.isDestroyed()) {
    if (debugTraceWindow.isMinimized()) debugTraceWindow.restore();
    debugTraceWindow.show();
    debugTraceWindow.focus();
    return true;
  }
  return false;
}

function openDebugTraceWindow(): void {
  if (!debugPanelEnabled || focusExistingDebugTraceWindow()) return;

  const preloadPath = fileURLToPath(
    new URL("../preload/index.cjs", import.meta.url),
  );
  const window = new BrowserWindow({
    width: 1480,
    height: 940,
    minWidth: 1000,
    minHeight: 620,
    show: false,
    title: "Bosagent Debugger",
    backgroundColor:
      WINDOW_BACKGROUNDS[nativeTheme.shouldUseDarkColors ? "dark" : "light"],
    webPreferences: {
      preload: preloadPath,
      additionalArguments: ["--bosagent-diagnostics-viewer"],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  debugTraceWindow = window;
  window.once("ready-to-show", () => window.show());
  window.once("closed", () => {
    if (debugTraceWindow === window) debugTraceWindow = null;
  });

  void loadRendererEntry(window, { ...rendererEntry, debugTraceWindow: true }).catch((error) => {
    process.stderr.write(
      `Bosagent debug renderer failed to load: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    if (!window.isDestroyed()) window.close();
  });
}

void (async () => {
smokeRuntime = __BOSAGENT_SMOKE__
  ? await loadSmokeRuntime(desktopStartupProfile)
  : undefined;
await desktopEvidence.initialize();
if (!desktopEvidence.ready || !desktopEvidence.store.canStartEventWriter) diagnosticsAttempted = true;
getOmpDiagnostics("runtime-unverified");

await runDesktopStartup(
  async (checkpoint) => {
    checkpoint("electron-ready");
    await app.whenReady();
    checkpoint("bootstrap");
    await smokeRuntime?.prepareAll();
    // Regenerate the derived non-secret models config at startup. A malformed
    // third-party registry must not prevent the rest of the desktop app opening.
    await getCustomOpenAiCompatibleService().catch(() => undefined);
    checkpoint("ipc");
    registerIpcHandlers();
    checkpoint("data-directories");
    const capabilityPaths = await createOmpDataPaths(userDataDirectory());
    checkpoint("runtime-resources");
    checkpoint("credentials-and-oauth");
    const capabilities = new OmpCapabilitiesAdapter(capabilityPaths, {
      hostDiagnostics,
      credentials: await getCredentialStore(),
      oauth: await getMcpOAuth(),
      memory: async () => {
        const current = (await desktopProjection.workspace({ action: "list" }))
          .current;
        return current && ompSessionHost
          ? ompSessionHost.memoryStatus(current.summary.id)
          : null;
      },
      probe: async (target) => (await getMcpProbe()).probe(target),
      mutate: (task) =>
        conversationAdapter.runConfigurationOperation(async () => {
          await ompSessionHost?.stopActiveSessions();
          return task();
        }),
    });
    runtimeMcpCapabilities = capabilities;
    const modelCapabilities = new OmpModelCapabilities(() => resolveObservedRuntime(), getOAuthManager);
    const desktopProjection: OmpDesktopProjection = new OmpDesktopProjection(
      capabilityPaths,
      {
        hostDiagnostics,
        modelCapabilities: models => modelCapabilities.resolve(models),
        keepAwakeChanged: enabled => { runtimeKeepAwake?.reconcile(enabled); },
        proxyChanged: proxy => { applyProxyPreferences(proxy); },
        configChanged: () => {
          if (mainWindow && !mainWindow.isDestroyed())
            mainWindow.webContents.send(IPC_CHANNELS.event, { type: "modelConfigChanged" });
        },
        hasBoundedExecution: sessionId => ompSessionHost?.hasBoundedExecution(sessionId) === true,
        hasSandboxedEvalBoundary: sessionId => ompSessionHost?.hasSandboxedEvalBoundary(sessionId) === true,
        hasEnforcedSandbox: sessionId => ompSessionHost?.hasEnforcedSandbox(sessionId) === true,
        clearTaskHistory: async (operation) => {
          if (!runtimeScheduledTasks)
            throw new Error("定时任务历史服务不可用。 ");
          await runtimeScheduledTasks.clearHistory(operation);
        },
        workspaceChanged: (sessionId) => {
          if (mainWindow && !mainWindow.isDestroyed())
            mainWindow.webContents.send(IPC_CHANNELS.event, {
              type: "workspaceChanged",
              sessionId,
              generation: 0,
            });
        },
        stopSession: async (sessionId, idleReserved = false) => {
          conversationAdapter.cancelDeferred(sessionId);
          // Stop waits for idle operations; their owner must retire the process directly.
          if (!idleReserved && conversationAdapter.isBusy(sessionId))
            await conversationAdapter.stop({
              sessionId,
              runId: desktopAgentProjection.state(sessionId).runId,
            });
          await ompSessionHost?.stopSession(sessionId);
        },
        prepareUsageDeletion: session => prepareUsageDeletion(capabilityPaths, session),
        purgeBrowser: async (sessionId) => {
          await runtimeBrowser?.purgeSession(sessionId);
        },
        browserArtifact: (sessionId, callId, turnId, runId) => {
          const artifactId =
            runtimeBrowser?.artifacts.forCall(sessionId, callId, turnId, runId) ?? null;
          if (artifactId && runtimeBrowser?.confirmHistory(sessionId, callId))
            desktopAgentProjection.publish(sessionId);
          return artifactId;
        },
        isSessionBusy: (sessionId) => conversationAdapter.isBusy(sessionId),
        runIdleSession: (sessionId, task) =>
          conversationAdapter.runIdleOperation(sessionId, task),
        openFile: async (path) => ({
          openedWith: await openWorkspaceFile(path),
        }),
        revealFile: async (path) => {
          shell.showItemInFolder(path);
        },
        applyWorktree: async (sessionId) => {
          if (
            !(await (await getOmpSessionHost()).applyManagedWorktree(sessionId))
          )
            throw new Error("当前会话没有隔离检出。");
        },
        discardWorktree: async (sessionId) => {
          const retained = await (
            await getOmpSessionHost()
          ).discardManagedWorktree(sessionId);
          if (retained)
            desktopAgentProjection.notice(
              sessionId,
              "隔离检出已丢弃。已变更或仍在使用的隔离分支已保留。",
            );
        },
      },
    );
    smokeRuntime?.wrapProjection(desktopProjection);
    checkpoint("desktop-state");
    await desktopProjection.prepareStartup();
    runtimeDesktopProjection = desktopProjection;
    // Proxy egress applies at startup from committed preferences; later
    // changes arrive through the proxyChanged observer.
    applyProxyPreferences((await desktopProjection.preferences()).proxy);
    runtimeKeepAwake = await createKeepAwakeRuntime({
      projection: desktopProjection, window: () => mainWindow,
      diagnostics: hostDiagnostics, log: desktopLog,
    });
    checkpoint("notifications");
    runtimeNotifications = new NotificationService(
      capabilityPaths.hostRoot,
      notificationSmokeNative
        ? createElectronNotificationBackend(Notification)
        : notificationSmokeRoot && smokeRuntime?.notificationBackend
          ? smokeRuntime.notificationBackend
          : isSmokeTest
            ? { isSupported: () => false, show: () => ({ close() {} }) }
            : createElectronNotificationBackend(Notification),
      desktopNotificationHost(capabilityPaths.hostRoot, desktopProjection, () => app.getLocale(), {
        windowState: () => ({
          focused: !!mainWindow?.isFocused(), visible: !!mainWindow?.isVisible(),
          minimized: !!mainWindow?.isMinimized(),
        }),
        restoreWindow: restoreMainWindow,
        emit: (event) => {
          if (mainWindow && !mainWindow.isDestroyed())
            mainWindow.webContents.send(IPC_CHANNELS.event, event);
        },
      }),
    );
    await runtimeNotifications.initialize(
      Object.values(desktopAgentProjection.allStates()),
    );
    desktopAgentProjection.subscribeNotificationObservations((value) =>
      runtimeNotifications?.observeAgent(value),
    );

    checkpoint("theme");
    applyNativeTheme(await desktopProjection.themePreference());
    nativeTheme.on("updated", () => {
      if (mainWindow && !mainWindow.isDestroyed())
        paintWindow(
          mainWindow,
          nativeTheme.shouldUseDarkColors ? "dark" : "light",
          true,
        );
    });
    checkpoint("session-services");
    const experts = new ExpertStore(capabilityPaths.hostRoot);
    const browserOwnedSession = (sessionId: string, cwd?: boolean) => resolveOwnedBrowserSession(
      desktopProjection.index, capabilityPaths.userDataRoot, sessionId, ompSessionHost, cwd,
    );
    const computerRuntime = await resolveObservedRuntime();
    const permissionSmokeState = { screenCapture: "not_granted", accessibility: "not_granted" } as const;
    const permissionSmokeValues: { screenCapture: "granted" | "not_granted"; accessibility: "granted" | "not_granted" } = { ...permissionSmokeState };
    runtimeBrowser = new BrowserService({
      root: capabilityPaths.hostRoot,
      hostDiagnostics,
      runtime: computerRuntime,
      getWindow: () => mainWindow ?? undefined,
      ownedSession: browserOwnedSession,
      isRunActive: (identity) => {
        const state = desktopAgentProjection.state(identity.sessionId);
        return (
          state.busy &&
          state.mode === "agent" &&
          state.runId === identity.runId &&
          state.generation === identity.generation
        );
      },
      permissionTier: (sessionId) =>
        runtimeDesktopProjection?.agentPermissionTier(sessionId) ?? Promise.resolve("readonly"),
      ...(process.env.BOSAGENT_CUA_BACKEND !== "0" ? {
        cuaClassify: (sessionId: string, runId: string, params: unknown, actorKey?: string) =>
          runtimeCua?.desktop.authorize(
            sessionId,
            runId,
            params,
            actorKey ? { actorKey, processGeneration: actorKey } : undefined,
          ) ?? {
            kind: "reject" as const, appKey: null, appName: null, message: "电脑执行端尚未就绪。",
          },
      } : {}),
      ...computerSessionTransport(getOmpSessionHost),
      publish: (snapshot) => {
        if (mainWindow && !mainWindow.isDestroyed())
          mainWindow.webContents.send(IPC_CHANNELS.event, {
            type: "computerUse",
            snapshot,
          });
      },
      publishApproval: (identity, request) =>
        desktopAgentProjection.hostUiRequest(identity, request),
      removeApproval: (id, request) =>
        desktopAgentProjection.hostUiCancel(id, request),
      openExternal: async (url) => {
        if (browserSmokeRoot) {
          (globalThis as any).__bosagentBrowserSmokeExternal = url;
          return;
        }
        await shell.openExternal(url);
      },
      checkDesktopPermissions: (signal) => browserSmokeRoot
        ? Promise.resolve({ ...permissionSmokeValues })
        : checkDesktopPermissions(computerRuntime, signal),
      requestDesktopPermission: async (permission, signal) => {
        if (browserSmokeRoot) {
          permissionSmokeValues[permission] = "granted";
          return "requestSent";
        }
        return requestDesktopSystemPermission(computerRuntime, permission, signal);
      },
      openDesktopPermissionSettings: async (permission) => {
        const pane =
          permission === "screenCapture"
            ? "Privacy_ScreenCapture"
            : "Privacy_Accessibility";
        try {
          await shell.openExternal(`x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?${pane}`);
        } catch {
          await shell.openExternal("x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension");
        }
      },
      openPath: async (path) => {
        const error = await shell.openPath(path);
        if (error) throw new Error("无法打开工作区文件。");
      },
      cuaUi: async (command) => runtimeCua?.handleUi(command) ?? null,
      // `runtimeCua` is assembled just below; the hook resolves it lazily so a
      // stop or takeover that lands later still reaches the Cua backend.
      cuaLifecycle: async (event) => {
        const backend = runtimeCua;
        if (!backend) return;
        if (event.kind === "stop")
          await backend.desktop.stop(event.sessionId, event.runId ?? "", event.epoch ?? 0);
        else if (event.kind === "takeover") await backend.desktop.takeover(event.sessionId);
        else backend.desktop.resume(event.sessionId);
      },
    });

    // The Cua backend is assembled after the browser host because both share one
    // DesktopControl owner. Missing Driver reports a configuration error only.
    if (process.env.BOSAGENT_CUA_BACKEND !== "0") {
      const resolveCuaContext = (
        sessionId: string,
        processGeneration: string,
        toolCallId: string,
      ): DesktopCallContext | null => {
        const state = desktopAgentProjection.state(sessionId);
        if (!state.busy || state.mode !== "agent" || !state.runId) return null;
        const tool = state.tools.find((item) => item.id === toolCallId);
        if (tool && tool.name !== "computer") return null;
        return {
          sessionId,
          runId: state.runId,
          processGeneration,
          generation: state.generation,
          actorKey: processGeneration,
          toolCallId,
          mode: "agent",
        };
      };
      runtimeCua = createCuaBackend({
        control: runtimeBrowser.control(),
        log: desktopLog,
        artifacts: runtimeBrowser.artifacts,
        resolveContext: resolveCuaContext,
        republish: (sessionId) => runtimeBrowser?.republish(sessionId),
        streamHost:
          process.platform === "darwin" ? createCuaStreamHost(() => mainWindow) : undefined,
      });
      runtimeBrowser.setCuaFacts((sessionId) => runtimeCua!.facts(sessionId));
      await runtimeCua.start();
    }

    respondToDesktopApproval = createDesktopApprovalResponder({
      browser: () => runtimeBrowser, desktopAgentProjection, desktopProjection,
      getOmpSessionHost, childApprovalTools, approvalDiagnostics,
      approveComputerForeground: (sessionId, processGeneration, callId, input) => {
        if (!runtimeCua) throw new Error("电脑执行端尚未就绪。");
        runtimeCua.approveForeground(sessionId, processGeneration, callId, input);
      },
      workspaceChanged: (sessionId) => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IPC_CHANNELS.event, {
          type: "workspaceChanged", sessionId, generation: 0,
        });
      },
    });
    const input = conversationInput({
      shortcutSkills: (ids, id) => {
        if (!runtimeSkills) throw new Error("Skill 服务不可用");
        return runtimeSkills.shortcutContext(ids, id);
      },
      shortcutMcp: () => {
        if (!runtimeMcpCapabilities) throw new Error("MCP 服务不可用");
        return runtimeMcpCapabilities.mcpConfig();
      },
      folders: folderReferenceStore,
      desktop: desktopProjection,
      attachments: attachmentService,
      host: getOmpSessionHost,
    });
    const conversationAdapter: OmpConversationAdapter = new OmpConversationAdapter({
      hostDiagnostics,
      ...conversationRuntime({
        desktop: desktopProjection, host: getOmpSessionHost, activeHost: () => ompSessionHost,
        experts, providers: configuredProviders, events: runtimeEventQueues,
      }),
      projection: desktopAgentProjection,
      beforePrompt: async (sessionId, runId, originContext, prompt) => {
        await (
          await getOmpSessionHost()
        ).configureSession(
          sessionId,
          await desktopProjection.runtimeSettings(sessionId),
          originContext,
        );
        if ((await desktopProjection.index.get(sessionId))?.kind === "chat")
          return;
        await desktopProjection.beginReview(sessionId, runId, prompt);
        const state = desktopAgentProjection.state(sessionId);
        if (state.mode === "agent")
          await runtimeBrowser!.beginRun({
            sessionId,
            runId,
            generation: state.generation,
            role: "root",
            mode: "agent",
            connectionId: randomUUID(),
            ...(await browserOwnedSession(sessionId)),
          });
      },
      authorizePrompt: async (command) => {
        if (
          (await desktopProjection.index.get(command.sessionId))?.kind ===
          "chat"
        )
          return;
        const mode = command.mode ?? "agent";
        await desktopProjection.prepareWriteIsolation(
          command.sessionId,
          mode,
          desktopAgentProjection.allStates(),
          async () => {
            const host = await getOmpSessionHost();
            await host.applyManagedWorktree(command.sessionId);
            if (await host.releaseManagedWorktree(command.sessionId))
              desktopAgentProjection.notice(
                command.sessionId,
                "隔离检出已清理；为保留 Git 历史，隔离分支仍保留在项目中。",
              );
          },
        );
      },
      ...input,
      clearPendingPrompt: async (sessionId, requestId) => {
        await desktopProjection.index.clearPendingPrompt(sessionId, requestId);
        if (mainWindow && !mainWindow.isDestroyed())
          mainWindow.webContents.send(IPC_CHANNELS.event, {
            type: "workspaceChanged",
            sessionId,
            generation: 0,
          });
      },
      logFailure: detail => recordConversationFailure(hostDiagnostics, detail),
    });
    runtimeConversationAdapter = conversationAdapter;
    const scheduledReadQueries: import("./scheduled-ports.js").ScheduledReadQueries = {
      identify: query => capabilities.scheduledReadBinding(query.server),
      execute: async (query, binding, signal) => {
        const probe = await getMcpProbe();
        if (signal.aborted) throw new Error("Scheduled query stopped");
        const target = await capabilities.scheduledReadTarget(query.server, binding);
        return probe.readQuery(target, query, signal);
      },
    };
    runtimeScheduledTasks = new ScheduledTaskService(
      capabilityPaths.hostRoot,
      desktopProjection,
      conversationAdapter,
      (event) => {
        if (mainWindow && !mainWindow.isDestroyed())
          mainWindow.webContents.send(IPC_CHANNELS.event, event);
      },
      {
        hostDiagnostics,
        registerSession: (sessionId, taskId, runId) => {
          runtimeNotifications?.registerScheduledSession(sessionId, taskId, runId);
        },
        releaseSession: (sessionId, runId) => {
          runtimeNotifications?.releaseScheduledSession(sessionId, runId);
        },
        committed: (commit) => {
          runtimeNotifications?.observeScheduled(commit);
        },
        targetsChanged: () => {
          void runtimeNotifications?.reconcileTargets().catch(() => {});
        },
      },
      undefined,
      scheduledReadQueries,
    );
    runtimeFigma = await createFigmaIntegration({ credentials: await getCredentialStore(), ipcMain, window: () => mainWindow ?? undefined, diagnostics: hostDiagnostics });
    runtimeMcpCreate = await startMcpCreateBridge(() => runtimeMcpCapabilities, () => mainWindow);
    runtimeSkills = await createSkillIntegration(capabilityPaths.hostRoot, desktopProjection, () => mainWindow, hostDiagnostics,
      // The Cua backend is assembled below; resolve it per call, never at
      // assembly time, so the guide follows the backend that actually runs.
      () => Boolean(runtimeCua));
    runtimeProjectRename = new ProjectRenameBridge({
      rename: (id, params, canCommit) => {
        if (runtimeSubagents?.childStates(id).some(state => state.busy)) throw new Error("请先等待子 Agent 完成，再修改项目文件夹名称。");
        return desktopProjection.renameProjectFolder(id, params, canCommit);
      },
      diagnostics: hostDiagnostics,
      changed: sessionId => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IPC_CHANNELS.event, { type: "workspaceChanged", sessionId, generation: 0 });
      },
    });
    await runtimeProjectRename.start();
    runtimeScopedCommand = await startScopedCommandBridge(hostDiagnostics);
    runtimeScheduledTools = new ScheduledToolBridge({
      service: runtimeScheduledTasks,
      hostDiagnostics,
      readQueries: scheduledReadQueries,
      projectForSource: (id) => desktopProjection.projectForScheduledSource(id),
    });
    checkpoint("scheduled-bridge");
    await runtimeScheduledTools.start();
    runtimeSubagents = new OmpSubagentProjection(capabilityPaths.hostRoot, {
      sessionDirectory: (id) => join(capabilityPaths.sessionRoot, id),
      observeResultRead: (id, fact) => hostDiagnostics?.recordFile(id ? { sessionId: diagnosticsSessionReference(id) } : {}, fact),
      isOwned: async (id) => !!(await desktopProjection.index.get(id)),
      stop: async (root, child) => {
        await (await getOmpSessionHost()).stopSubagent(root, child);
      },
      emit: (snapshot) => {
        if (mainWindow && !mainWindow.isDestroyed())
          mainWindow.webContents.send(IPC_CHANNELS.event, {
            type: "orchestration",
            snapshot,
          });
      },
    });
    checkpoint("subagents");
    await runtimeSubagents.list();
    registerOmpDesktopIpc({
      applyTheme: (theme) => {
        const resolved = applyNativeTheme(theme);
        for (const window of [mainWindow, debugTraceWindow])
          if (window && !window.isDestroyed()) paintWindow(window, resolved, window === mainWindow);
      },
      skills: (command) => runtimeSkills!.service.execute(command),
      ipcMain,
      getWindow: () => mainWindow ?? undefined,
      getDesktopDirectory: () => app.getPath("desktop"),
      chooseGeneratedImagePath: async (defaultName, extension) => {
        if (!mainWindow || mainWindow.isDestroyed())
          throw new Error("另存不可用。");
        const result = await dialog.showSaveDialog(mainWindow, {
          defaultPath: defaultName,
          filters: [{ name: "Image", extensions: [extension] }],
          properties: ["createDirectory", "showOverwriteConfirmation"],
        });
        return result.canceled ? null : result.filePath ?? null;
      },
      openDebugTraceWindow,
      getDiagnosticsWindow: () => debugPanelEnabled ? debugTraceWindow ?? undefined : undefined,
      clearHistory: () =>
        runHistoryClear(conversationAdapter, () =>
          desktopProjection.workspace({
            action: "clearHistory",
            confirmed: true,
          }),
        ),
      projection: desktopProjection,
      keepAwake: runtimeKeepAwake,
      proxyTest: async (command) => probeProxyConnection(command.proxy),
      getHealth: () => ({
        status: "ready",
        workerPid: process.pid,
        capabilities: ["diagnostics", "sessions"],
        appVersion: app.getVersion(),
        dataDirectory: userDataDirectory(),
        electronVersion: process.versions.electron ?? "",
        nodeVersion: process.versions.node,
        workerStartedAt: desktopStartedAt,
        lastError: null,
      }),
      getSystemLocale: () => app.getLocale(),
      auth: async (command) => (await getAuthAdapter()).execute(command),
      scheduledTasks: (command) => runtimeScheduledTasks!.execute(command, undefined, { validated: true }),
      notifications: (command) => runtimeNotifications!.execute(command),
      notificationTargetsChanged: () => {
        void runtimeNotifications?.reconcileTargets().catch(() => {});
      },
      orchestration: (command) => executeSubagentOrchestration(command, {
        projection: runtimeSubagents!, session: (id) => desktopProjection.index.get(id),
        interrupt: interruptFailedRuntimeProjection,
      }),
      computerUse: (command) => runtimeBrowser!.executeUi(command, { validated: true }),
      presentAgent: (result) => {
        const states = Object.fromEntries(
          Object.entries(result.states).map(([id, state]) => [
            id,
            runtimeBrowser!.presentAgent(runtimeSubagents!.decorate(state)),
          ]),
        );
        for (const state of Object.values(result.states))
          if (state.sessionId)
            for (const child of runtimeSubagents!.childStates(state.sessionId, id => desktopAgentProjection.state(id)))
              states[child.sessionId!] = child;
        const presented = runtimeBrowser!.presentAgent(runtimeSubagents!.decorate(result.state));
        const publications: Record<string, string> = {};
        for (const [id, state] of Object.entries(states)) {
          const reference = preparePublication(state);
          if (reference) publications[id] = reference;
        }
        return { ...result, state: presented, states, publications, publicationRef: preparePublication(presented) };
      },
      presentWorkspace: async (result) => {
        runtimeBrowser?.selectUiSession(result.current?.summary.id ?? null);
        if (result.current?.summary.sdkFeedId) {
          return runtimeSubagents!.associateLiveSdkEntries(result);
        }
        // Cold start reads the workspace before the durable task projection is
        // loaded; presenting first would drop every restored Agent entry.
        // A broken task store must not fail the workspace read itself.
        await runtimeSubagents?.ready().catch(() => undefined);
        return runtimeSubagents!.decorateWorkspace(result);
      },
      agent: async (command) => {
        let sessionModelSelection: {
          sessionId: string;
          modelSelection: { provider: string; modelId: string };
          updatedAt: string;
        } | undefined;
        if (
          [
            "mcpConfig",
            "saveMcpServer",
            "deleteMcpServer",
            "setMcpServerEnabled",
            "testMcpServer",
            "mcpOAuthLogin",
            "mcpOAuthLogout",
            "mcpOAuthCancel",
          ].includes(command.action)
        ) {
          const capabilityResult = await executeOmpCapabilityAction(
            capabilities,
            command,
          );
          const currentId = await desktopProjection.currentSessionId();
          return {
            state: currentId
              ? desktopAgentProjection.state(currentId)
              : initialAgentState(),
            states: desktopAgentProjection.allStates(),
            ...capabilityResult,
          };
        }
        if (command.action === "respond") {
          if (!command.sessionId)
            throw new Error("Approval response requires a session");
          await respondToDesktopApproval!(
            command.sessionId,
            command.id,
            command.generation,
            command.value,
          );
        } else if (command.action === "stop") {
          const browser = runtimeBrowser;
          await stopOmpRunBeforeBrowserCleanup(
            () => conversationAdapter.stop(command).then(() => undefined),
            browser
              ? () => browser.stopRun(command.sessionId)
              : undefined,
          );
        } else if (
          command.action === "prompt" ||
          command.action === "steer" ||
          command.action === "followUp"
        ) {
          await conversationAdapter.execute(command);
        } else if (command.action === "interjectQueued") {
          await conversationAdapter.interjectQueued(command);
        } else if (command.action === "sendQueued") {
          await conversationAdapter.sendQueued(command);
        } else if (command.action === "withdrawQueued") {
          conversationAdapter.withdrawQueued(
            command.sessionId,
            command.queueId,
          );
        } else if (command.action === "cancelAdmission") {
          await conversationAdapter.cancelAdmission(
            command.sessionId,
            command.requestId,
            command.revision,
          );
        } else if (command.action === "fork") {
          const current = await desktopProjection.ensureSessionOpen(
            command.sessionId,
          );
          const entry = current.tree.find(
            (item) => item.id === command.entryId,
          );
          if (!entry?.canContinue)
            throw new Error("仅支持复制用户消息或完整助手回复的分支。");
          const id = await conversationAdapter.fork(
            command.sessionId,
            command.entryId,
            command.position,
            entry.kind === "user" && command.position === "before"
              ? entry.text
              : null,
          );
          await desktopProjection.adoptFork(command.sessionId, id);
          mainWindow?.webContents.send(IPC_CHANNELS.event, {
            type: "workspaceChanged",
            sessionId: id,
            generation: 0,
          });
        } else if (command.action === "navigate") {
          const current = await desktopProjection.ensureSessionOpen(
            command.sessionId,
          );
          const entry = current.tree.find(
            (item) => item.id === command.entryId,
          );
          if (!entry?.canContinue)
            throw new Error("仅支持从用户消息或完整助手回复继续。");
          await conversationAdapter.navigate(
            command.sessionId,
            command.entryId,
            entry.kind === "user" ? entry.text : null,
          );
          await desktopProjection.workspace({
            action: "preview",
            sessionId: command.sessionId,
            entryId: null,
          });
          mainWindow?.webContents.send(IPC_CHANNELS.event, {
            type: "workspaceChanged",
            sessionId: command.sessionId,
            generation: 0,
          });
        } else if (command.action === "compact") {
          const current = await desktopProjection.ensureSessionOpen(
            command.sessionId,
          );
          if (current.previewId) throw new Error("请先返回当前会话分支。");
          await conversationAdapter.compact(command.sessionId);
          mainWindow?.webContents.send(IPC_CHANNELS.event, {
            type: "workspaceChanged",
            sessionId: command.sessionId,
            generation: 0,
          });
        } else if (command.action === "savePermissions") {
          const captured = desktopAgentProjection.state(command.sessionId).busy
            ? await desktopProjection.captureActivePermissions(command.sessionId)
            : false;
          try {
            await desktopProjection.saveSessionPermissions(command.sessionId, {
              revision: command.revision,
              tools: command.tools,
              localExecutionAccepted: command.localExecutionAccepted,
            });
          } catch (error) {
            if (captured)
              desktopProjection.clearActivePermissions(command.sessionId);
            throw error;
          }
        } else if (command.action === "saveConfig") {
          if (
            Object.values(desktopAgentProjection.allStates()).some(
              (state) => state.busy,
            )
          )
            throw new Error("请先停止运行中的会话，再修改模型设置。");
          await conversationAdapter.runConfigurationOperation(async () => {
            // approvalMode and the platform sandbox are launch-time contracts, so
            // a policy change only takes effect in a rebuilt child.
            //
            // Tightening must stop the children carrying the old, wider policy
            // first: a full-access child runs `--approval-mode yolo` with no
            // sandbox, and it must never survive the downgrade that the user is
            // asking for. Only `default`-profile sessions read their sandbox mode
            // from `localExecutionAccepted`, so read-only sessions stay running.
            //
            // Widening holds no such risk — every live child is already at or
            // below the new policy — so it persists the config without paying a
            // teardown, and each session rebuilds on its next resume.
            const widening = !(
              await desktopProjection.hasFullAccessSessions()
            );
            if (!widening)
              await ompSessionHost?.stopActiveSessions("default");
            await desktopProjection.saveConfig(
              command.config,
              await configuredProviders(),
            );
          });
        } else if (command.action === "saveExpert") {
          const catalog = await experts.execute(command.command);
          for (const profile of experts.catalog().profiles)
            if (!profile.enabled)
              await desktopProjection.clearPendingExpert(profile.id);
          if (
            command.command.action === "delete" ||
            command.command.action === "uninstallMarket"
          )
            await desktopProjection.clearPendingExpert(command.command.id);
          const currentId = await desktopProjection.currentSessionId();
          return {
            state: currentId
              ? desktopAgentProjection.state(currentId)
              : initialAgentState(),
            states: desktopAgentProjection.allStates(),
            experts: catalog,
          };
        } else if (
          command.action === "setDefaultModel" ||
          command.action === "selectModel"
        ) {
          const providers = await configuredProviders();
          if (command.action === "setDefaultModel") {
            await desktopProjection.selectDefaultModel(
              command.provider,
              command.model,
              command.revision,
              providers,
            );
          } else {
            await desktopProjection.selectSessionModel(
              command.sessionId,
              command.provider,
              command.model,
              command.revision,
              providers,
            );
            const saved = await desktopProjection.index.get(command.sessionId);
            if (!saved?.modelSelection)
              throw new Error("Saved model selection is unavailable");
            sessionModelSelection = {
              sessionId: command.sessionId,
              modelSelection: saved.modelSelection,
              updatedAt: saved.updatedAt,
            };
          }
        } else if (command.action === "setThinking") {
          await desktopProjection.setThinking(command, await configuredProviders());
        } else if (command.action === "setImageModel") {
          const config = await desktopProjection.modelConfig(
            await configuredProviders(),
          );
          if (config.revision !== command.revision) {
            throw new Error("Model configuration revision has changed");
          }
          const service = await getCustomOpenAiCompatibleService();
          if (!service.setImageModel) {
            throw new Error("Image model selection is unavailable");
          }
          await conversationAdapter.runConfigurationOperation(async () => {
            await ompSessionHost?.stopProviderSessions(command.provider);
            await service.setImageModel!(command.provider, command.model);
            await desktopProjection.bumpConfigRevision();
          });
        } else if (
          command.action !== "state" &&
          command.action !== "config" &&
          command.action !== "experts"
        ) {
          throw new Error(
            `Agent action ${command.action} is not available until OMP credential and approval acceptance`,
          );
        }
        const currentId = await desktopProjection.currentSessionId();
        const result = {
          state: currentId
            ? desktopAgentProjection.state(currentId)
            : initialAgentState(),
          states: desktopAgentProjection.allStates(),
        };
        if (command.action === "experts")
          return { ...result, experts: experts.catalog() };
        if (
          command.action === "config" ||
          command.action === "saveConfig" ||
          command.action === "savePermissions" ||
          command.action === "setDefaultModel" ||
          command.action === "selectModel" ||
          command.action === "setImageModel" ||
          command.action === "setThinking"
        ) {
          if (
            command.action === "savePermissions" &&
            currentId !== command.sessionId
          )
            return result;
          const providers = await configuredProviders();
          const config = await desktopProjection.modelConfig(providers);
          return {
            ...result,
            config,
            ...(sessionModelSelection ? { sessionModelSelection } : {}),
          };
        }
        return result;
      },
      attachments: attachmentService,
      nativeHost: {
        openAgentDirectory: async () => {
          const paths = await createOmpDataPaths(userDataDirectory());
          const error = await shell.openPath(paths.ompConfigDirectory);
          if (error) throw new Error(error);
        },
        openLogDirectory: async () => {
          const error = await shell.openPath(desktopEvidence.store.root);
          if (error) throw new Error(error);
        },
        revealInFolder: async (path) => {
          shell.showItemInFolder(path);
        },
        openExternal: async (url) => {
          await shell.openExternal(url);
        },
        restart: async () => {
          if (
            Object.values(desktopAgentProjection.allStates()).some(
              (state) => state.busy,
            )
          )
            throw new Error("Stop active sessions before restarting OMP");
          if (!ompSessionHost) return;
          const active = (await ompSessionHost.listSessions()).filter(
            (session) => ompSessionHost!.isActive(session.sessionId),
          );
          for (const session of active)
            await ompSessionHost.stopSession(session.sessionId);
          for (const session of active)
            await ompSessionHost.resumeSession(session.sessionId);
        },
      },
      chooseDirectory: async () => {
        if (uiParitySmokeRoot && uiParityProfile === "files")
          return join(uiParitySmokeRoot, "file-query-project");
        if (!mainWindow) return null;
        const result = await dialog.showOpenDialog(mainWindow, {
          properties: ["openDirectory", "createDirectory"],
        });
        return result.canceled ? null : (result.filePaths[0] ?? null);
      },
      suggestProjectFiles: async (cwd, path) =>
        listWorkspaceDirectory(cwd, path),
      readProjectFilePreview: readWorkspaceFilePreview,
    });
    checkpoint("scheduled-tasks");
    await runtimeScheduledTasks.initialize();
    checkpoint("window");
    openMainWindow(() => checkpoint("renderer-loaded"));
    desktopEvidence.startupComplete = true;
  },
  {
    userDataDirectory: userDataDirectory(),
    logDirectory: desktopEvidence.store.bootDirectory,
    version: app.getVersion(),
    packaged: app.isPackaged,
    operationId: randomUUID(),
    diagnosticsObserver: observation => hostDiagnostics?.recordStartup({ hostOperationId: observation.operationId }, observation),
    diagnosticsReady: () => diagnosticsWriterReady && !diagnosticsService?.health.unavailable && !diagnosticsService?.health.failure,
    onFailure: async (message) => {
      process.stderr.write(`${message}\n`);
      try {
        if (!isSmokeTest) dialog.showErrorBox("BosAgent 无法启动", message);
      } finally {
        await shutdownOmp().catch(() => undefined);
        app.exit(1);
      }
    },
  },
);
})();

const quitLifecycle = createQuitLifecycle({
  hasActiveTasks: () => Boolean(runtimeConversationAdapter?.hasActiveTasks()) ||
    doctorAgentService?.getProjection().status === "running",
  confirm: async () => {
    const locale = resolveSupportedLocale(await runtimeDesktopProjection?.localePreference() ?? "system", app.getLocale());
    const window = mainWindow;
    const options = quitDialogOptions(locale);
    if (window && !window.isDestroyed()) {
      if (window.isMinimized()) window.restore();
      window.show();
      return (await dialog.showMessageBox(window, options)).response === 1;
    }
    return (await dialog.showMessageBox(options)).response === 1;
  },
  shutdown: () => shutdownOmp(),
  quit: () => app.quit(),
});
app.on("before-quit", event => {
  quitLifecycle.beforeQuit(event);
});
app.on("will-quit", () => {
  runtimeKeepAwake?.dispose();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
