import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, opendir, rename, unlink, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { OmpModelSelection } from "../../shared/omp-connections.js";
import {
  DEFAULT_DOCTOR_AGENT_BUDGET,
  doctorAgentTaskProjectionSchema,
  doctorAgentTriageReportSchema,
  emptyDoctorAgentTaskProjection,
  type DoctorAgentBudget,
  type DoctorAgentGrant,
  type DoctorAgentPayerChoice,
  type DoctorAgentTaskProjection,
  type DoctorAgentTriageReport,
  type DoctorAgentUsage,
} from "../../shared/doctor-agent.js";
import { redactDiagnosticCredentials } from "../../shared/diagnostics-content.js";
import type { ChatModelDefinition } from "../omp/chat-runtime.js";
import type { OmpModelGateway } from "../omp/model-gateway.js";
import {
  cleanupDoctorDirectories,
  executeDoctorAgent,
  measureDoctorDiskUsage,
  type DoctorAgentExecutionHandle,
} from "./agent-adapter.js";

const MAX_STATE_BYTES = 1024 * 1024; // 1 MiB hard ceiling for task state
const MAX_REPORT_BYTES = 256 * 1024; // 256 KiB hard ceiling for single case report
const MAX_REPORTS = 16;
const MAX_REPORTS_DIR_BYTES = 4 * 1024 * 1024; // 4 MiB total ceiling for reports directory
const MAX_REPORT_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days retention
const MAX_DIR_SCAN_ENTRIES = 32; // Bounded scan limit

export type ResolvedDoctorModel =
  | {
      readonly isOAuth: true;
      readonly recipient: string;
      readonly payer: string;
    }
  | {
      readonly isOAuth: false;
      readonly target: { readonly baseUrl: string; readonly api: string };
      readonly environment: Record<string, string>;
      readonly recipient: string;
      readonly payer: string;
      readonly customModelDefinition?: ChatModelDefinition;
      readonly connectionFingerprint?: string;
    };

export interface DoctorAgentServiceOptions {
  readonly root: string;
  readonly resolveRuntime: () => Promise<{
    readonly bunPath: string;
    readonly ompCliPath: string;
    readonly bundledRuntimeDirectory: string;
    readonly doctorExtensionPath: string;
    readonly gatewayExtensionPath: string;
  }>;
  readonly resolveModel: (
    selection: OmpModelSelection,
  ) => Promise<ResolvedDoctorModel>;
  readonly modelGateway?: OmpModelGateway;
  readonly onChanged?: (projection: DoctorAgentTaskProjection) => void;
  readonly executeAgent?: typeof executeDoctorAgent;
}

export interface DoctorAgentPrepareParams {
  readonly caseId: string;
  readonly evidenceId: string;
  readonly modelSelection: OmpModelSelection;
  readonly payer: DoctorAgentPayerChoice;
  readonly customBudget?: Partial<DoctorAgentBudget>;
}

export interface DoctorAgentStartParams {
  readonly taskId: string;
  readonly generation: number;
  readonly evidencePath: string;
  readonly consentConfirmed: boolean;
}

interface PersistedDoctorAgentState {
  readonly version: 1;
  readonly generationCounter: number;
  readonly projection: DoctorAgentTaskProjection;
}

function sanitizeErrorMessage(_error: unknown): string {
  return "Doctor Agent operation unavailable";
}

function computeConnectionFingerprint(model: ResolvedDoctorModel & { readonly isOAuth: false }): string {
  if (model.connectionFingerprint) return model.connectionFingerprint;
  const h = createHash("sha256");
  h.update(model.target.baseUrl);
  h.update(":");
  h.update(model.target.api);
  h.update(":");
  for (const [k, v] of Object.entries(model.environment).sort()) {
    h.update(k);
    h.update("=");
    h.update(v);
  }
  if (model.customModelDefinition) {
    h.update(model.customModelDefinition.providerId);
  }
  return h.digest("hex").slice(0, 32);
}

async function readBoundedNofollowFile(filePath: string, maxBytes: number): Promise<string | null> {
  let handle: FileHandle | undefined;
  try {
    const source = await lstat(filePath);
    if (!source.isFile() || source.isSymbolicLink() || source.size > maxBytes) {
      throw new Error("unavailable");
    }
    const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
    handle = await open(filePath, flags);
    const st = await handle.stat();
    if (!st.isFile() || st.size > maxBytes) {
      throw new Error("unavailable");
    }
    const buf = Buffer.alloc(st.size);
    const { bytesRead } = await handle.read(buf, 0, st.size, 0);
    if (bytesRead !== st.size) {
      throw new Error("unavailable");
    }
    return buf.toString("utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error("unavailable");
  } finally {
    if (handle) {
      await handle.close();
    }
  }
}

export class DoctorAgentService {
  private projection: DoctorAgentTaskProjection = emptyDoctorAgentTaskProjection();
  private readonly stateFile: string;
  private readonly tempStateFile: string;
  private readonly reportsDir: string;
  private readonly tempReportFile: string;
  private activeRun?: {
    readonly taskId: string;
    readonly generation: number;
    readonly grantId: string;
    readonly handle: DoctorAgentExecutionHandle;
    readonly sessionDirectory: string;
    readonly tempDirectory: string;
    readonly homeDirectory: string;
    readonly modelInfo: ResolvedDoctorModel & { readonly isOAuth: false };
  };
  private generationCounter = 0;
  private mutationLock: Promise<void> = Promise.resolve();
  private readonly pendingCompletions = new Set<Promise<void>>();
  private loadPromise?: Promise<void>;
  private loaded = false;
  private disposed = false;
  private revokedTaskId: string | null = null;

  constructor(private readonly options: DoctorAgentServiceOptions) {
    this.stateFile = join(options.root, "doctor-agent-state-v1.json");
    this.tempStateFile = join(options.root, "doctor-agent-state-v1.json.tmp");
    this.reportsDir = join(options.root, "reports");
    this.tempReportFile = join(this.reportsDir, "report-write.tmp");
  }

  async ready(): Promise<void> {
    if (this.loaded) return;
    if (!this.loadPromise) {
      this.loadPromise = this.loadPersistedState();
    }
    await this.loadPromise;
  }

  getProjection(): DoctorAgentTaskProjection {
    return this.projection;
  }

  /**
   * Reads a saved triage report for a case by ID.
   * Completely read-only: does not start models, does not alter business state, does not clean/write to disk.
   */
  async readTriageReport(caseId: string): Promise<DoctorAgentTriageReport | null> {
    await this.ready();
    const parsed = z.string().uuid().safeParse(caseId);
    if (!parsed.success) {
      throw new Error("invalid");
    }
    const targetPath = join(this.reportsDir, `report-${parsed.data}.json`);
    const raw = await readBoundedNofollowFile(targetPath, MAX_REPORT_BYTES);
    if (raw === null) {
      return null;
    }
    try {
      const parsedObj = JSON.parse(raw);
      const validated = doctorAgentTriageReportSchema.safeParse(parsedObj);
      if (!validated.success) {
        throw new Error("unavailable");
      }
      const generatedAt = Date.parse(validated.data.generatedAt);
      if (validated.data.caseId !== parsed.data || !Number.isFinite(generatedAt) ||
          validated.data.taskId === this.revokedTaskId ||
          generatedAt > Date.now() || Date.now() - generatedAt > MAX_REPORT_AGE_MS) {
        throw new Error("unavailable");
      }
      return validated.data;
    } catch {
      throw new Error("unavailable");
    }
  }

  private updateProjection(patch: Partial<DoctorAgentTaskProjection>): void {
    this.projection = Object.freeze({
      ...this.projection,
      ...patch,
    });
    this.options.onChanged?.(this.projection);
  }

  private async loadPersistedState(): Promise<void> {
    try {
      const raw = await readBoundedNofollowFile(this.stateFile, MAX_STATE_BYTES);
      if (raw === null) {
        this.loaded = true;
        return;
      }
      const parsed = JSON.parse(raw) as PersistedDoctorAgentState;
      if (parsed.version !== 1 || !parsed.projection) {
        this.updateProjection({
          error: "Doctor Agent persisted state corrupted or unsupported version",
        });
        this.loaded = true;
        return;
      }
      const validated = doctorAgentTaskProjectionSchema.safeParse(parsed.projection);
      if (!validated.success) {
        this.updateProjection({
          error: "Doctor Agent persisted state failed schema validation",
        });
        this.loaded = true;
        return;
      }

      let restored = validated.data;
      this.generationCounter = Math.max(this.generationCounter, parsed.generationCounter || restored.generation);

      // In-flight tasks upon restart must be marked cancelled, NEVER pretend running succeeded or replay
      if (restored.status === "running" || restored.status === "awaiting_evidence") {
        restored = Object.freeze({
          ...restored,
          status: "cancelled",
          error: "Task interrupted by application restart",
        });
      }

      this.projection = restored;
      this.loaded = true;
      this.options.onChanged?.(this.projection);
    } catch (err) {
      this.updateProjection({
        error: `Failed to load Doctor Agent state: ${sanitizeErrorMessage(err)}`,
      });
      this.loaded = true;
    }
  }

  private async savePersistedState(): Promise<void> {
    try {
      const payload: PersistedDoctorAgentState = {
        version: 1,
        generationCounter: this.generationCounter,
        projection: this.projection,
      };
      const text = JSON.stringify(payload, null, 2);
      const byteLen = Buffer.byteLength(text, "utf8");
      if (byteLen > MAX_STATE_BYTES) {
        return;
      }
      await mkdir(this.options.root, { recursive: true, mode: 0o700 });
      const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_NOFOLLOW ?? 0);
      const handle = await open(this.tempStateFile, flags, 0o600);
      try {
        await handle.writeFile(text, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(this.tempStateFile, this.stateFile);
    } catch {
      // Do not crash execution on persistence failure; keep in-memory projection
    }
  }

  private async pruneReportsDirectory(): Promise<void> {
    try {
      await mkdir(this.reportsDir, { recursive: true, mode: 0o700 });
      const entries = [];
      const directory = await opendir(this.reportsDir);
      for await (const entry of directory) {
        entries.push(entry);
        if (entries.length > MAX_DIR_SCAN_ENTRIES) {
          throw new Error("Reports directory scan exceeded bounded limit");
        }
      }
      const now = Date.now();
      const reportFiles: Array<{ name: string; path: string; size: number; mtimeMs: number }> = [];
      let totalBytes = 0;

      for (const entry of entries) {
        if (entry.name === "report-write.tmp") {
          const temporary = join(this.reportsDir, entry.name);
          const st = await lstat(temporary);
          if (!st.isFile() || st.isSymbolicLink()) throw new Error("unavailable");
          await unlink(temporary);
          continue;
        }
        if (!/^report-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$/i.test(entry.name)) {
          throw new Error(`Unexpected file in reports directory: ${entry.name}`);
        }
        const fullPath = join(this.reportsDir, entry.name);
        const st = await lstat(fullPath);
        if (!st.isFile() || st.isSymbolicLink()) {
          throw new Error(`Non-file entry in reports directory: ${entry.name}`);
        }
        totalBytes += st.size;
        reportFiles.push({ name: entry.name, path: fullPath, size: st.size, mtimeMs: st.mtimeMs });
      }

      // Sort oldest first
      reportFiles.sort((a, b) => a.mtimeMs - b.mtimeMs);

      // Prune expired (> 30 days) or over capacity (> 16 files or > 4 MiB)
      for (const rf of [...reportFiles]) {
        const isExpired = now - rf.mtimeMs > MAX_REPORT_AGE_MS;
        const isOverCount = reportFiles.length >= MAX_REPORTS; // Leave room for new report
        const isOverBytes = totalBytes + MAX_REPORT_BYTES > MAX_REPORTS_DIR_BYTES;
        if (isExpired || isOverCount || isOverBytes) {
          await unlink(rf.path);
          totalBytes -= rf.size;
          const idx = reportFiles.indexOf(rf);
          if (idx >= 0) reportFiles.splice(idx, 1);
        }
      }
    } catch (err) {
      throw new Error(`Failed to prune reports directory: ${sanitizeErrorMessage(err)}`);
    }
  }

  private async saveTriageReport(caseId: string, report: DoctorAgentTriageReport, isCurrent: () => boolean): Promise<void> {
    const parsedCaseId = z.string().uuid().parse(caseId);
    const targetPath = join(this.reportsDir, `report-${parsedCaseId}.json`);
    const text = JSON.stringify(report, null, 2);
    const byteLen = Buffer.byteLength(text, "utf8");
    if (byteLen > MAX_REPORT_BYTES) {
      throw new Error("Triage report size exceeds 256 KiB limit");
    }

    await this.pruneReportsDirectory();

    const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_NOFOLLOW ?? 0);
    const handle = await open(this.tempReportFile, flags, 0o600);
    try {
      await handle.writeFile(text, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (!isCurrent()) {
      await unlink(this.tempReportFile);
      return;
    }
    await rename(this.tempReportFile, targetPath);
  }

  private async serialized<T>(action: () => Promise<T>): Promise<T> {
    const prevLock = this.mutationLock;
    let release: () => void = () => {};
    this.mutationLock = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      await prevLock;
      await this.ready();
      const res = await action();
      await this.savePersistedState();
      return res;
    } finally {
      release();
    }
  }

  /**
   * Prepares the triage request, checking model support and budget limits.
   * If there is an existing active run, it is cancelled first.
   * If the selected model is OAuth-based, it is rejected as unsupported without
   * requesting credentials or calling the provider.
   * If supported, transitions to 'awaiting_consent' with explicit recipient, payer and budget.
   */
  async prepareTriage(
    params: DoctorAgentPrepareParams,
  ): Promise<DoctorAgentTaskProjection> {
    this.revokeCurrentRun();
    return this.serialized(async () => {
      if (this.disposed) {
        throw new Error("DoctorAgentService is disposed");
      }

      if (this.activeRun && this.projection.status === "running") {
        await this.cancelTriageLocked(this.activeRun.taskId, this.activeRun.generation);
      }

      const modelInfo = await this.options.resolveModel(params.modelSelection);
      if (this.disposed) throw new Error("DoctorAgentService is disposed");

      if (modelInfo.isOAuth) {
        this.updateProjection({
          taskId: null,
          status: "idle",
          grant: null,
          triageReport: null,
          error: null,
          unsupportedReason:
            "OAuth accounts are currently unsupported for Doctor Agent until budget constraints and gateway observation parity are implemented.",
        });
        return this.projection;
      }

      const budget: DoctorAgentBudget = Object.freeze({
        maxRequests: params.customBudget?.maxRequests ?? DEFAULT_DOCTOR_AGENT_BUDGET.maxRequests,
        maxInputBytes: params.customBudget?.maxInputBytes ?? DEFAULT_DOCTOR_AGENT_BUDGET.maxInputBytes,
        deadlineMs: params.customBudget?.deadlineMs ?? DEFAULT_DOCTOR_AGENT_BUDGET.deadlineMs,
      });

      const taskId = randomUUID();
      const grantId = randomUUID();
      const preparedAt = Date.now();
      const nextGeneration = ++this.generationCounter;
      const connectionFingerprint = computeConnectionFingerprint(modelInfo);

      const grant: DoctorAgentGrant = Object.freeze({
        grantId,
        taskId,
        caseId: params.caseId,
        evidenceId: params.evidenceId,
        generation: nextGeneration,
        modelSelection: params.modelSelection,
        recipient: modelInfo.recipient,
        payer: params.payer,
        accountDescription: modelInfo.payer,
        connectionFingerprint,
        budget,
        preparedAt,
        authorizedAt: 0, // Set upon user consent confirmation
        deadline: 0, // Set upon user consent confirmation
      });

      this.updateProjection({
        taskId,
        generation: nextGeneration,
        status: "awaiting_consent",
        grant,
        triageReport: null,
        error: null,
        unsupportedReason: null,
        diskUsage: null,
      });

      return this.projection;
    });
  }

  /**
   * Starts the Doctor Agent triage investigation once user consent has been confirmed.
   * Spawns an isolated Bun/OMP child, attaches budget-constrained gateway, and collects the report.
   */
  async startTriage(
    params: DoctorAgentStartParams,
  ): Promise<DoctorAgentTaskProjection> {
    return this.serialized(async () => {
      if (this.disposed) {
        throw new Error("DoctorAgentService is disposed");
      }

      if (!params.consentConfirmed) {
        throw new Error("User consent is required before starting Doctor Agent triage");
      }

      const currentGrant = this.projection.grant;
      if (
        !currentGrant ||
        this.projection.status !== "awaiting_consent" ||
        this.projection.taskId !== params.taskId ||
        this.projection.generation !== params.generation
      ) {
        throw new Error("Invalid or expired triage preparation state");
      }

      if (!this.options.modelGateway) {
        throw new Error("Model gateway is required for Doctor Agent model triage");
      }

      const modelInfo = await this.options.resolveModel(currentGrant.modelSelection);
      if (modelInfo.isOAuth) {
        throw new Error("OAuth accounts are unsupported for Doctor Agent");
      }

      // Re-verify connection fingerprint has not changed since preparation
      const activeFingerprint = computeConnectionFingerprint(modelInfo);
      if (activeFingerprint !== currentGrant.connectionFingerprint) {
        throw new Error("Connection credentials or target changed since preparation; please re-consent");
      }

      const runtime = await this.options.resolveRuntime();

      // Re-verify state after awaiting resolvers
      if (
        this.disposed ||
        this.projection.taskId !== params.taskId ||
        this.projection.generation !== params.generation ||
        this.revokedTaskId === params.taskId ||
        this.projection.status !== "awaiting_consent"
      ) {
        throw new Error("Triage start aborted due to intervening state change");
      }

      const taskId = params.taskId;
      const generation = params.generation;
      const authorizedAt = Date.now();
      const deadline = authorizedAt + currentGrant.budget.deadlineMs;

      // Update grant with actual authorization timestamp and deadline
      const authorizedGrant: DoctorAgentGrant = Object.freeze({
        ...currentGrant,
        authorizedAt,
        deadline,
      });

      const sessionDirectory = join(this.options.root, "sessions", taskId);
      const tempDirectory = join(this.options.root, "temp", taskId);
      const homeDirectory = join(this.options.root, "home", taskId);
      const reportPath = join(sessionDirectory, "triage-report.json");

      this.updateProjection({
        status: "running",
        grant: authorizedGrant,
        error: null,
      });

      // Attach to Model Gateway with budget constraint
      const gatewayEnv = await this.options.modelGateway.attach(
        taskId,
        authorizedGrant.modelSelection,
        modelInfo.environment,
        {
          doctorTaskId: taskId,
          generation,
          grantId: authorizedGrant.grantId,
          budget: {
            maxRequests: authorizedGrant.budget.maxRequests,
            maxInputBytes: authorizedGrant.budget.maxInputBytes,
            deadline: authorizedGrant.deadline,
          },
          onUsageUpdate: (usage) => {
            if (this.projection.taskId === taskId && this.projection.generation === generation) {
              const currentReport = this.projection.triageReport;
              if (currentReport) {
                const updatedReport: DoctorAgentTriageReport = {
                  ...currentReport,
                  usage: {
                    ...currentReport.usage,
                    requestsMade: usage.requestsCount,
                    inputBytesSent: usage.inputBytes,
                  },
                };
                this.updateProjection({ triageReport: updatedReport });
              }
            }
          },
        },
      );
      if (this.disposed || this.revokedTaskId === taskId) {
        this.options.modelGateway.revokeDoctorGrant(taskId, taskId, generation, authorizedGrant.grantId);
        await this.options.modelGateway.detach(taskId);
        throw new Error("Triage start cancelled");
      }
      const gatewayPort = this.options.modelGateway.getPort(taskId);

      const executionHandle = (this.options.executeAgent ?? executeDoctorAgent)(
        {
          bunPath: runtime.bunPath,
          ompCliPath: runtime.ompCliPath,
          bundledRuntimeDirectory: runtime.bundledRuntimeDirectory,
          doctorExtensionPath: runtime.doctorExtensionPath,
          gatewayExtensionPath: runtime.gatewayExtensionPath,
          evidencePath: params.evidencePath,
          taskId,
          caseId: authorizedGrant.caseId,
          evidenceId: authorizedGrant.evidenceId,
          sessionDirectory,
          tempDirectory,
          homeDirectory,
          gatewayUrl: gatewayEnv.BOSAGENT_MODEL_GATEWAY_URL,
          gatewayKey: gatewayEnv.BOSAGENT_MODEL_GATEWAY_KEY,
          gatewayProvider: gatewayEnv.BOSAGENT_MODEL_GATEWAY_PROVIDER,
          gatewayPort,
          modelSelection: authorizedGrant.modelSelection,
          customModelDefinition: modelInfo.customModelDefinition,
          reportPath,
        },
        authorizedGrant.budget,
      );

      this.activeRun = {
        taskId,
        generation,
        grantId: authorizedGrant.grantId,
        handle: executionHandle,
        sessionDirectory,
        tempDirectory,
        homeDirectory,
        modelInfo,
      };

      // Asynchronously handle run completion
      const completion = (async () => {
        try {
          const result = await executionHandle.promise;
          await this.serialized(async () => {

          // Discard late results if cancelled or superseded
          if (
            this.projection.taskId !== taskId ||
            this.projection.generation !== generation ||
            this.projection.status === "cancelled"
            || this.revokedTaskId === taskId || this.disposed
          ) {
            return;
          }

          const gatewayUsage = this.options.modelGateway?.getDoctorUsage(taskId);
          const finalUsage: DoctorAgentUsage = {
            requestsMade: gatewayUsage?.requestsCount ?? 0,
            inputBytesSent: gatewayUsage?.inputBytes ?? 0,
            estimatedCost: null,
            isEstimated: false,
            durationMs: Date.now() - authorizedAt,
          };

          if (result.triageReport) {
            if (result.triageReport.caseId !== authorizedGrant.caseId ||
                result.triageReport.taskId !== taskId ||
                result.triageReport.evidenceId !== authorizedGrant.evidenceId) {
              throw new Error("unavailable");
            }
            // Defense-in-depth sanitization on loaded report
            let hasRedacted = result.triageReport.redacted;
            const sanitize = (text: string) => {
              const res = redactDiagnosticCredentials(text);
              if (res.redacted) hasRedacted = true;
              return res.text;
            };

            const sanitizedReport: DoctorAgentTriageReport = {
              ...result.triageReport,
              summary: sanitize(result.triageReport.summary),
              hypotheses: result.triageReport.hypotheses.map(sanitize),
              excluded: result.triageReport.excluded.map(sanitize),
              gaps: result.triageReport.gaps.map(sanitize),
              nextSteps: result.triageReport.nextSteps.map(sanitize),
              evidenceRefs: result.triageReport.evidenceRefs.map(sanitize),
              evidenceRequest: result.triageReport.evidenceRequest
                ? {
                    reason: sanitize(result.triageReport.evidenceRequest.reason),
                    requestedScope: result.triageReport.evidenceRequest.requestedScope
                      ? sanitize(result.triageReport.evidenceRequest.requestedScope)
                      : undefined,
                    requestedCategories: result.triageReport.evidenceRequest.requestedCategories?.map(sanitize),
                  }
                : null,
              usage: finalUsage,
              operationLog: result.operationLog ?? result.triageReport.operationLog,
              redacted: hasRedacted,
            };

            // Reliably persist report to root/reports/report-<caseId>.json
            let persistError: string | null = null;
            try {
              await this.saveTriageReport(authorizedGrant.caseId, sanitizedReport, () =>
                this.revokedTaskId !== taskId && !this.disposed &&
                this.projection.taskId === taskId && this.projection.generation === generation);
            } catch (err) {
              persistError = `Failed to persist triage report: ${sanitizeErrorMessage(err)}`;
            }
            if (this.revokedTaskId === taskId || this.disposed) return;

            const nextStatus = sanitizedReport.evidenceRequest
              ? "awaiting_evidence"
              : "completed";

            this.updateProjection({
              status: nextStatus,
              triageReport: sanitizedReport,
              diskUsage: result.diskUsage,
              error: persistError,
            });
          } else {
            this.updateProjection({
              status: "failed",
              diskUsage: result.diskUsage,
              error: "Doctor Agent settled without generating a valid triage report",
            });
          }
          });
        } catch (err) {
          await this.serialized(async () => {
          if (
            this.projection.taskId === taskId &&
            this.projection.generation === generation &&
            this.projection.status !== "cancelled"
            && this.revokedTaskId !== taskId && !this.disposed
          ) {
            this.updateProjection({
              status: "failed",
              error: sanitizeErrorMessage(err),
            });
          }
          });
        } finally {
          await this.serialized(async () => {
          if (this.options.modelGateway) {
            await this.options.modelGateway.detach(taskId);
          }
          await cleanupDoctorDirectories({ sessionDirectory, tempDirectory, homeDirectory });
          if (this.activeRun?.taskId === taskId && this.activeRun.generation === generation) {
            this.activeRun = undefined;
          }
          });
        }
      })().catch(async (error: unknown) => {
        await this.serialized(async () => {
          if (this.projection.taskId === taskId && this.projection.generation === generation) {
            this.updateProjection({ error: sanitizeErrorMessage(error) });
          }
        });
      });
      this.pendingCompletions.add(completion);
      void completion.then(
        () => this.pendingCompletions.delete(completion),
        () => this.pendingCompletions.delete(completion),
      );

      return this.projection;
    });
  }

  /**
   * Cancels the active triage task immediately.
   * Revokes the gateway grant for this generation, aborts the child process,
   * measures disk usage, cleans up private directories, and drops any late report.
   */
  async cancelTriage(
    taskId: string,
    generation: number,
  ): Promise<DoctorAgentTaskProjection> {
    this.revokeCurrentRun(taskId, generation);
    return this.serialized(() => this.cancelTriageLocked(taskId, generation));
  }

  private revokeCurrentRun(taskId = this.projection.taskId, generation = this.projection.generation): void {
    if (!taskId || this.projection.taskId !== taskId || this.projection.generation !== generation) return;
    // Settled reports outlive the execution that produced them.
    if (this.projection.status !== "awaiting_consent" && this.projection.status !== "running") return;
    this.revokedTaskId = taskId;
    const grant = this.projection.grant;
    if (grant) this.options.modelGateway?.revokeDoctorGrant(taskId, taskId, generation, grant.grantId);
    const run = this.activeRun;
    if (run?.taskId === taskId && run.generation === generation) void run.handle.abort();
  }

  private async cancelTriageLocked(taskId: string, generation: number): Promise<DoctorAgentTaskProjection> {
      if (this.projection.taskId !== taskId || this.projection.generation !== generation) {
        return this.projection;
      }
      if (this.projection.status !== "awaiting_consent" && this.projection.status !== "running") {
        return this.projection;
      }

      // Immediately mark cancelled synchronously
      this.updateProjection({
        status: "cancelled",
        triageReport: null,
        error: null,
      });

      const run = this.activeRun;
      if (run && run.taskId === taskId && run.generation === generation) {
        // Synchronously revoke gateway grant matching identity & generation
        if (this.options.modelGateway) {
          this.options.modelGateway.revokeDoctorGrant(
            taskId,
            taskId,
            generation,
            run.grantId,
          );
        }

        await run.handle.abort();

        const diskUsage = await measureDoctorDiskUsage(
          run.sessionDirectory,
          run.tempDirectory,
          run.homeDirectory,
        );

        await cleanupDoctorDirectories({
          sessionDirectory: run.sessionDirectory,
          tempDirectory: run.tempDirectory,
          homeDirectory: run.homeDirectory,
        });

        if (this.options.modelGateway) {
          await this.options.modelGateway.detach(taskId);
        }

        this.activeRun = undefined;

        this.updateProjection({
          diskUsage,
        });
      }

      const caseId = this.projection.grant?.caseId;
      if (caseId && z.string().uuid().safeParse(caseId).success) {
        const reportPath = join(this.reportsDir, `report-${caseId}.json`);
        const raw = await readBoundedNofollowFile(reportPath, MAX_REPORT_BYTES);
        if (raw !== null) {
          let report: DoctorAgentTriageReport;
          try {
            report = doctorAgentTriageReportSchema.parse(JSON.parse(raw));
          } catch {
            throw new Error("unavailable");
          }
          if (report.caseId !== caseId) throw new Error("unavailable");
          // A prepared replacement has no ownership of an earlier generation's report.
          if (report.taskId === taskId) await unlink(reportPath);
        }
      }
      return this.projection;
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.revokeCurrentRun();
    // Completion handlers take the mutation lock themselves. Drain them only
    // after releasing it, otherwise disposal waits on its own queued cleanup.
    try {
      await this.serialized(async () => {
        if (this.activeRun) {
          const { taskId, generation } = this.activeRun;
          await this.cancelTriageLocked(taskId, generation);
        }
      });
    } finally {
      await Promise.all([...this.pendingCompletions]);
    }
  }
}
