import { observeCaughtApplicationFailure } from '../diagnostics/application-errors.js';
import { archivedDoctorCase, doctorArchivePage, persistRotatingDoctorCases } from "./case-archive.js";
import { loadDoctorCases, type PersistedDoctorFile } from "./case-storage.js";
import { createIncidentCase, incidentCaseId, type IncidentCaseInput } from "./incident-case.js";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import {
  DOCTOR_LIMITS,
  DoctorOperationError,
  emptyDoctorSnapshot,
  doctorCommandSchema,
  doctorReadSchema,
  type DoctorCase,
  type DoctorCommand,
  type DoctorIssue,
  type DoctorRead,
  type DoctorReadResult,
  type DoctorSnapshot,
  type DoctorTarget,
  type DoctorObjectEvidence,
} from "../../shared/doctor.js";
import {
  DiagnosticsError,
  type DiagnosticsFilter,
  type DiagnosticsPage,
  type DiagnosticsPageRequest,
} from "../../shared/diagnostics.js";
import type { DiagnosticsService } from "../diagnostics/service.js";
import { containsDiagnosticCredential } from "../../shared/diagnostics-content.js";


const ISSUE_BY_DIAGNOSTICS_ERROR: Record<string, DoctorIssue> = {
  missing: "missing",
  expired: "expired",
  cleared: "cleared",
  corrupt: "corrupt",
  unsupported: "unsupported",
  busy: "pending",
  capacity: "capacity",
  writer_unavailable: "writer_unavailable",
};

const MAX_CONCURRENT_READS = 16;
const READER_TIMEOUT_MS = 5000;

interface IdempotentRecord {
  expectedRevision: number;
  target: DoctorTarget;
  note: string;
}

export interface DoctorServiceOptions {
  readonly resolveFailure?: (reference: import('../../shared/application-errors.js').DiagnosticFailureReference) => Promise<DoctorCase['evidence'] | null>;
  readonly root: string;
  readonly diagnosticsRoot: string;
  readonly readerWorkerUrl: URL;
  readonly context: () => {
    appBootId: string;
    buildRef: string;
    runtimeRef: string | null;
    service?: DiagnosticsService;
  };
  readonly resolveTarget: (target: DoctorTarget) => Promise<{ sessionRef: string | null; objects?: readonly DoctorObjectEvidence[] }>;
  readonly onChanged: () => void;
}

export class DoctorService {
  private readonly casesFile: string;
  private snapshot: DoctorSnapshot = emptyDoctorSnapshot();
  private loaded = false;
  private loadPromise?: Promise<void>;
  private storageIssue?: DoctorIssue;
  private disposed = false;

  private readonly idempotentCaptures = new Map<string, IdempotentRecord>();

  private mutationLock: Promise<void> = Promise.resolve();
  private queuedMutations = 0;

  private readerWorker?: Worker;
  private readerWorkerReady?: Promise<void>;
  private startupReject?: (err: DiagnosticsError) => void;
  private readRequestId = 0;
  private readonly pendingReads = new Map<number, {
    resolve: (page: DiagnosticsPage) => void;
    reject: (err: DiagnosticsError) => void;
    timer: NodeJS.Timeout;
  }>();

  constructor(private readonly options: DoctorServiceOptions) {
    this.casesFile = join(options.root, "doctor-cases-v1.json");
  }

  private async withMutationLock<T>(fn: () => Promise<T>): Promise<T> {
    if (this.disposed) throw new DoctorOperationError("unavailable");
    if (this.queuedMutations >= MAX_CONCURRENT_READS) throw new DoctorOperationError("busy");
    this.queuedMutations++;
    const previous = this.mutationLock;
    const { promise, resolve } = Promise.withResolvers<void>();
    this.mutationLock = promise;
    await previous;
    try { return await fn(); }
    finally { this.queuedMutations--; resolve(); }
  }

  private notifyChanged(): void {
    try {
      this.options.onChanged();
    } catch {
      // Listener failure must not fail a successful commit
    }
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    this.loadPromise ??= this.load();
    await this.loadPromise;
  }

  private async load(): Promise<void> {
    const result = await loadDoctorCases(this.casesFile);
    this.storageIssue = result.issue;
    if (result.snapshot) this.snapshot = result.snapshot;
    this.loaded = true;
  }

  private async persist(next: PersistedDoctorFile): Promise<PersistedDoctorFile> {
    if (this.disposed) throw new DoctorOperationError("unavailable");
    return persistRotatingDoctorCases(this.options.root, this.casesFile, next);
  }

  /** Main-only recovered evidence; boot identity is never supplied by Renderer. */
  async ensureIncidentCase(input: IncidentCaseInput): Promise<string> {
    await this.ensureLoaded();
    return this.withMutationLock(async () => {
      if (this.storageIssue) throw new DoctorOperationError("unavailable");
      const id = incidentCaseId(input.id);
      if (await this.getCase(id)) return id;
      const revision = this.snapshot.revision + 1;
      const cases = [createIncidentCase(input, id, revision), ...this.snapshot.cases];
      const currentCaseId = this.snapshot.currentCaseId ?? id;
      const saved = await this.persist({ version: 1, revision, currentCaseId, cases });
      this.snapshot = { ...this.snapshot, revision, cases: saved.cases, currentCaseId };
      this.notifyChanged();
      return id;
    });
  }

  private checkNote(note: string): void {
    if (note.length > DOCTOR_LIMITS.noteCharacters) {
      throw new DoctorOperationError("invalid");
    }
    if (containsDiagnosticCredential(note)) throw new DoctorOperationError("sensitive_note");
  }

  private rememberCapture(
    requestId: string,
    expectedRevision: number,
    target: DoctorTarget,
    note: string
  ): void {
    if (this.idempotentCaptures.size >= 64) {
      const oldest = this.idempotentCaptures.keys().next().value;
      if (oldest !== undefined) this.idempotentCaptures.delete(oldest);
    }
    this.idempotentCaptures.set(requestId, { expectedRevision, target, note });
  }

  async execute(command: DoctorCommand): Promise<DoctorSnapshot> {
    const parsedCommand = doctorCommandSchema.safeParse(command);
    if (!parsedCommand.success) throw new DoctorOperationError("invalid");
    const cmd = parsedCommand.data;
    const markedAt = Date.now();

    return this.withMutationLock(async () => {
      await this.ensureLoaded();
      if (this.disposed || this.storageIssue) throw new DoctorOperationError("unavailable");

      if (cmd.action === "capture") {
        this.checkNote(cmd.note);

        const cached = this.idempotentCaptures.get(cmd.requestId);
        if (cached) {
          const targetMatches = JSON.stringify(cmd.target) === JSON.stringify(cached.target);
          const noteMatches = cmd.note === cached.note;
          if (!targetMatches || !noteMatches) {
            throw new DoctorOperationError("conflict");
          }
          if (cmd.expectedRevision !== cached.expectedRevision && cmd.expectedRevision !== this.snapshot.revision) {
            throw new DoctorOperationError("conflict");
          }
          return this.snapshot;
        }

        if (cmd.expectedRevision !== this.snapshot.revision) {
          throw new DoctorOperationError("conflict");
        }

        // The app/runtime identity and explicit target are fixed before target resolution.
        const ctx = { ...this.options.context() };

        this.snapshot = { ...this.snapshot, capturing: true };
        this.notifyChanged();

        try {
          if (this.disposed) throw new DoctorOperationError("unavailable");

          let sessionRef: string | null = null;
          let objects: readonly DoctorObjectEvidence[] | undefined;
          let targetMissing = false;
          if (cmd.target.kind === "session") {
            try {
              const resolved = await this.options.resolveTarget(cmd.target);
              if (!resolved || resolved.sessionRef === null) {
                targetMissing = true;
              } else {
                sessionRef = resolved.sessionRef;
                objects = resolved.objects;
              }
            } catch {
              targetMissing = true;
            }
          }

          if (this.disposed) throw new DoctorOperationError("unavailable");

          const issues: DoctorIssue[] = [];
          if (cmd.target.kind === "session" && (cmd.target.sourceLimited || (cmd.target.objects?.length && (!objects?.length || objects.some(object => !object.confirmed)))))
            issues.push("object_identity_unconfirmed");
          let watermark: number | null = null;
          let status: "partial" | "unavailable" = "partial";

          if (targetMissing) {
            issues.push("missing");
            status = "unavailable";
          }

          if (!ctx.service) {
            issues.push("writer_unavailable");
            status = "unavailable";
          } else {
            let drained = false;
            try {
              drained = await ctx.service.recorder.drain(1000);
            } catch {
              drained = false;
            }
            const health = ctx.service.health;
            if (!drained && !health.failure) issues.push("pending");
            if (health.failure === "capacity") issues.push("capacity");
            if (health.failure) {
              issues.push("writer_unavailable");
              if (health.writtenWatermark <= 0) {
                status = "unavailable";
              }
            }
            if (health.dropped > 0 || health.lossPending > 0) {
              issues.push("missing");
            }
            watermark = health.writtenWatermark;
            if (watermark === 0) {
              issues.push("not_recorded");
              status = "unavailable";
            }
          }

          if (watermark === null || watermark === 0) {
            status = "unavailable";
          }

          let failureEvidence: DoctorCase['evidence'] | undefined;
          if (cmd.target.kind === 'application' && cmd.target.failure) {
            const reference = cmd.target.failure;
            failureEvidence = await this.options.resolveFailure?.(reference).catch(() => null) ?? {
              appBootId: reference.appBootId, watermark: null, sessionRef: null,
              buildRef: 'unknown', runtimeRef: null, status: 'unavailable', issues: [reference.recorded ? 'missing' : 'not_recorded'],
            };
          }
          const caseId = randomUUID();
          const nextRevision = this.snapshot.revision + 1;
          const newCase: DoctorCase = {
            id: caseId,
            revision: nextRevision,
            evidenceId: randomUUID(),
            createdAt: markedAt,
            // Persist only normalized target identity, never untrusted display IDs.
            target: cmd.target.kind === "session" ? { kind: "session", sessionId: cmd.target.sessionId } : cmd.target,
            note: cmd.note,
            evidence: {
              appBootId: ctx.appBootId,
              watermark,
              sessionRef,
              buildRef: ctx.buildRef,
              runtimeRef: ctx.runtimeRef,
              status,
              issues: Object.freeze(issues),
              ...(objects ? { objects } : {}),
              ...failureEvidence,
            },
          };

          const nextCases = [newCase, ...this.snapshot.cases];
          const nextFile: PersistedDoctorFile = {
            version: 1,
            revision: nextRevision,
            currentCaseId: caseId,
            cases: nextCases,
          };
          const saved = await this.persist(nextFile);

          this.snapshot = {
            revision: nextRevision,
            capturing: false,
            currentCaseId: caseId,
            cases: Object.freeze(saved.cases),
          };
          this.rememberCapture(cmd.requestId, cmd.expectedRevision, cmd.target, cmd.note);
          this.notifyChanged();
          return this.snapshot;
        } catch (error) {
          this.snapshot = { ...this.snapshot, capturing: false };
          this.notifyChanged();
          if (error instanceof DoctorOperationError) throw error;
          throw new DoctorOperationError("unavailable", undefined, { cause: error });
        }
      }

      if (cmd.action === "annotate") {
        if (cmd.expectedRevision !== this.snapshot.revision) throw new DoctorOperationError("conflict");
        this.checkNote(cmd.note);
        const target = this.snapshot.cases.find(item => item.id === cmd.caseId);
        if (!target) throw new DoctorOperationError("missing");
        if (target.note === cmd.note) return this.snapshot;
        const revision = this.snapshot.revision + 1;
        const cases = this.snapshot.cases.map(item => item === target ? { ...item, revision, note: cmd.note } : item);
        const saved = await this.persist({ version: 1, revision, currentCaseId: this.snapshot.currentCaseId, cases });
        this.snapshot = { ...this.snapshot, revision, cases: saved.cases };
        this.notifyChanged();
        return this.snapshot;
      }

      if (cmd.action === "select") {
        if (cmd.expectedRevision !== this.snapshot.revision) {
          throw new DoctorOperationError("conflict");
        }
        const target = await this.getCase(cmd.caseId);
        if (!target) {
          throw new DoctorOperationError("missing");
        }
        if (this.snapshot.currentCaseId === cmd.caseId) {
          return this.snapshot;
        }

        const nextRevision = this.snapshot.revision + 1;
        const nextFile: PersistedDoctorFile = {
          version: 1,
          revision: nextRevision,
          currentCaseId: cmd.caseId,
          cases: this.snapshot.cases.some(item => item.id === cmd.caseId) ? this.snapshot.cases : [target, ...this.snapshot.cases],
        };
        const saved = await this.persist(nextFile);

        this.snapshot = {
          revision: nextRevision,
          capturing: false,
          currentCaseId: cmd.caseId,
          cases: saved.cases,
        };
        this.notifyChanged();
        return this.snapshot;
      }

      throw new DoctorOperationError("invalid");
    });
  }

  async getCase(id: string): Promise<DoctorCase | null> {
    await this.ensureLoaded();
    if (this.disposed || this.storageIssue) throw new DoctorOperationError("unavailable");
    return this.snapshot.cases.find(item => item.id === id) ?? await archivedDoctorCase(this.options.root, id);
  }

  async read(request: DoctorRead): Promise<DoctorReadResult> {
    const parsedRequest = doctorReadSchema.safeParse(request);
    if (!parsedRequest.success) throw new DoctorOperationError("invalid");
    const req = parsedRequest.data;

    await this.ensureLoaded();
    if (this.storageIssue) return { type: "unavailable", issue: this.storageIssue };
    if (this.disposed) return { type: "unavailable", issue: "writer_unavailable" };

    if (req.action === "snapshot") {
      return { type: "snapshot", snapshot: this.snapshot };
    }

    if (req.action === "archive") return { type: "archive", ...await doctorArchivePage(this.options.root, this.snapshot.cases, req.cursor) };

    if (req.action === "events") {
      const targetCase = this.snapshot.cases.find((item) => item.id === req.caseId);
      if (!targetCase) return { type: "unavailable", issue: "missing" };
      if (!req.application && targetCase.target.kind === "session" && targetCase.evidence.sessionRef === null)
        return { type: "unavailable", issue: "missing" };

      if (targetCase.evidence.watermark === null || targetCase.evidence.watermark === 0) {
        const issue = targetCase.evidence.issues.includes("writer_unavailable") ? "writer_unavailable" : "not_recorded";
        return { type: "unavailable", issue };
      }

      const filter: DiagnosticsFilter = {
        appBootId: targetCase.evidence.appBootId,
        authorizationRevision: 0,
        ...(!req.application && targetCase.evidence.sessionRef ? { sessionId: targetCase.evidence.sessionRef } : {}),
        ...(req.name ? { name: req.name } : {}),
        ...(req.from === undefined ? {} : { from: req.from }),
        ...(req.to === undefined ? {} : { to: req.to }),
      };
      const pageRequest: DiagnosticsPageRequest = {
        filter,
        ...(req.cursor ? { cursor: req.cursor } : {}),
        ...(req.direction ? { direction: req.direction } : {}),
        watermark: targetCase.evidence.watermark,
      };

      try {
        const page = await this.queryReaderWorker(pageRequest);
        const issues: readonly DoctorIssue[] = Object.freeze(
          Array.from(new Set([...page.issues, ...targetCase.evidence.issues]))
        );
        return {
          type: "events",
          page: {
            events: page.events,
            ...(page.cursor ? { cursor: page.cursor } : {}),
            watermark: page.watermark,
            issues,
            scannedBytes: page.scannedBytes,
            encodedBytes: page.encodedBytes,
          },
        };
      } catch (error) {
        observeCaughtApplicationFailure(error);
        if (error instanceof DiagnosticsError) {
          if (error.code === "expired" && error.message === "cleared") {
            return { type: "unavailable", issue: "cleared" };
          }
          return { type: "unavailable", issue: ISSUE_BY_DIAGNOSTICS_ERROR[error.code] ?? "writer_unavailable" };
        }
        return { type: "unavailable", issue: "writer_unavailable" };
      }
    }

    throw new DoctorOperationError("invalid");
  }

  private async getReaderWorker(): Promise<Worker> {
    if (this.disposed) throw new DiagnosticsError("writer_unavailable");
    if (this.readerWorker && this.readerWorkerReady) {
      await this.readerWorkerReady;
      if (this.disposed || !this.readerWorker) throw new DiagnosticsError("writer_unavailable");
      return this.readerWorker;
    }

    const { promise, resolve, reject } = Promise.withResolvers<void>();
    this.readerWorkerReady = promise;
    this.startupReject = reject;

    let worker: Worker;
    try {
      worker = new Worker(this.options.readerWorkerUrl, {
        workerData: { root: this.options.diagnosticsRoot },
      });
    } catch {
      this.readerWorker = undefined;
      this.readerWorkerReady = undefined;
      this.startupReject = undefined;
      throw new DiagnosticsError("writer_unavailable");
    }
    this.readerWorker = worker;

    const startupTimer = setTimeout(() => {
      if (this.readerWorker === worker) {
        this.failReaderWorker("busy");
      }
    }, READER_TIMEOUT_MS);

    worker.on("message", (msg: unknown) => {
      if (worker !== this.readerWorker) return;
      if (!msg || typeof msg !== "object") return;
      const res = msg as Record<string, unknown>;
      if (res.ready === true) {
        clearTimeout(startupTimer);
        this.startupReject = undefined;
        resolve();
        return;
      }
      if ("error" in res && typeof res.error === "string" && !("id" in res)) {
        clearTimeout(startupTimer);
        this.failReaderWorker((res.error as DiagnosticsError["code"]) ?? "corrupt");
        return;
      }
      if (typeof res.id === "number") {
        const pending = this.pendingReads.get(res.id);
        if (!pending) return;
        clearTimeout(pending.timer);
        this.pendingReads.delete(res.id);
        if ("page" in res) {
          pending.resolve(res.page as DiagnosticsPage);
        } else if ("error" in res) {
          pending.reject(
            new DiagnosticsError(
              res.error as DiagnosticsError["code"],
              typeof res.message === "string" ? res.message : undefined
            )
          );
        }
      }
    });

    worker.on("error", () => {
      clearTimeout(startupTimer);
      if (worker === this.readerWorker) {
        this.failReaderWorker("writer_unavailable");
      }
    });
    worker.on("exit", () => {
      clearTimeout(startupTimer);
      if (worker === this.readerWorker) {
        this.failReaderWorker("writer_unavailable");
      }
    });

    try {
      await promise;
    } catch (err) {
      clearTimeout(startupTimer);
      if (this.readerWorker === worker) this.failReaderWorker(err instanceof DiagnosticsError ? err.code : "writer_unavailable");
      throw err;
    }

    return worker;
  }

  private failReaderWorker(code: DiagnosticsError["code"]): void {
    const worker = this.readerWorker;
    this.readerWorker = undefined;
    this.readerWorkerReady = undefined;

    if (this.startupReject) {
      this.startupReject(new DiagnosticsError(code));
      this.startupReject = undefined;
    }

    for (const pending of this.pendingReads.values()) {
      clearTimeout(pending.timer);
      pending.reject(new DiagnosticsError(code));
    }
    this.pendingReads.clear();

    if (worker) {
      void worker.terminate().catch(() => {});
    }
  }

  private async queryReaderWorker(pageRequest: DiagnosticsPageRequest): Promise<DiagnosticsPage> {
    if (this.disposed) throw new DiagnosticsError("writer_unavailable");
    if (this.pendingReads.size >= MAX_CONCURRENT_READS) {
      throw new DiagnosticsError("busy");
    }

    const { promise: resultPromise, resolve, reject } = Promise.withResolvers<DiagnosticsPage>();
    const id = ++this.readRequestId;

    const overallTimer = setTimeout(() => {
      this.failReaderWorker("busy");
    }, READER_TIMEOUT_MS);

    this.pendingReads.set(id, { resolve, reject, timer: overallTimer });

    try {
      const worker = await this.getReaderWorker();
      try {
        worker.postMessage({ id, page: pageRequest });
      } catch {
        this.failReaderWorker("writer_unavailable");
      }
    } catch (err) {
      this.pendingReads.delete(id);
      clearTimeout(overallTimer);
      reject(err instanceof DiagnosticsError ? err : new DiagnosticsError("writer_unavailable"));
    }

    return resultPromise;
  }

  async dispose(): Promise<void> {
    this.disposed = true;

    const worker = this.readerWorker;
    this.failReaderWorker("writer_unavailable");

    if (worker) {
      try {
        await worker.terminate();
      } catch {}
    }
    await this.mutationLock;
  }
}
