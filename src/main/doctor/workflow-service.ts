import { workerFailureCause } from './worker-failure.js';
import { observeCaughtApplicationFailure } from '../diagnostics/application-errors.js';
import { readDoctorEventEvidence } from "./event-evidence.js";
import { doctorEvidenceScope } from "./evidence-scope.js";
import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, realpath, rm } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, sep } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { DoctorCase } from '../../shared/doctor.js';
import {
  DOCTOR_WORKFLOW_LIMITS as LIMITS, DoctorWorkflowError, doctorWorkflowCommandSchema,
  doctorWorkflowReadSchema, emptyDoctorWorkflowSnapshot,
  type DoctorWorkflowCommand, type DoctorWorkflowRead,
  type DoctorWorkflowReadResult, type DoctorWorkflowSnapshot,
} from '../../shared/doctor-workflow.js';
import type { EvidenceBundleResult, CreateEvidenceBundleInput } from '../../shared/diagnostics-evidence.js';
import { imageMimeType } from '../../shared/image-type.js';
import type { DoctorEvidenceJob, DoctorImageReadJob, DoctorWorkerJob, DoctorWorkerResult, DoctorWorkerSuccess } from './evidence-worker.js';
import { bundleFilename } from './bundle-filename.js';
import type { DoctorWorkflowOptions } from './workflow-options.js';
export type { DoctorWorkflowOptions } from './workflow-options.js';
import type { Prepared, StagedImage } from './workflow-staging.js';

export class DoctorWorkflowService {
  private state: DoctorWorkflowSnapshot = emptyDoctorWorkflowSnapshot();
  private images: StagedImage[] = [];
  private prepared: Prepared | null = null;
  private generation = 0;
  private worker?: { readonly stop: () => Promise<void>; readonly reject: (error: DoctorWorkflowError) => void };
  private stagingWrite?: Promise<void>;
  private readonly stagingPaths = new Set<string>();
  private disposed = false;
  private ready?: Promise<void>;
  private imageMutation = false;
  private commandBusy = false;
  private committing = false;
  private cancelling = false;
  private saveController?: AbortController;
  private activeSave?: Promise<string>;
  constructor(private readonly options: DoctorWorkflowOptions) {}
  private async initialize(): Promise<void> {
    this.ready ??= (async () => {
      // This directory contains only this service's generated temporary files.
      // It has no cases, native history or user-selected final exports.
      await rm(this.options.root, { recursive: true, force: true });
      await mkdir(this.options.root, { recursive: true, mode: 0o700 });
    })();
    await this.ready;
    if (this.disposed) throw new DoctorWorkflowError('unavailable');
  }
  private publish(patch: Partial<DoctorWorkflowSnapshot>): void {
    this.state = { ...this.state, ...patch, revision: this.state.revision + 1 };
    try { this.options.onChanged(); } catch { /* a closed Renderer can read the same task later */ }
  }
  getSnapshot(): DoctorWorkflowSnapshot { return this.state; }
  private assertRevision(expected: number): void {
    if (this.disposed) throw new DoctorWorkflowError('unavailable');
    if (expected !== this.state.revision) throw new DoctorWorkflowError('conflict');
  }
  private assertGeneration(generation: number): void {
    if (this.disposed || generation !== this.generation) throw new DoctorWorkflowError('cancelled');
  }
  private async discardPreview(): Promise<void> {
    const prior = this.prepared;
    this.prepared = null;
    if (prior) {
      const evidenceId = this.state.preview?.evidenceId;
      if (evidenceId) await this.options.onEvidenceRevoked?.(evidenceId);
      await rm(dirname(prior.path), { recursive: true, force: true });
    }
  }
  private async resetCase(caseId: string): Promise<void> {
    const generation = this.generation;
    if (this.state.caseId === caseId) return;
    await this.discardPreview();
    for (const image of this.images) await rm(image.path, { force: true });
    this.assertGeneration(generation);
    this.images = [];
    this.publish({ caseId, preview: null, attachments: [], savedPath: null, error: null, status: 'idle' });
  }
  async getApprovedEvidence(previewId: string, authorizationRevision: number): Promise<{ readonly path: string; readonly caseId: string; readonly evidenceId: string }> {
    const preview = this.state.preview, prepared = this.prepared;
    if (this.disposed || !preview || !prepared || preview.previewId !== previewId || preview.authorizationRevision !== authorizationRevision)
      throw new DoctorWorkflowError('expired');
    const item = await this.options.readCase(preview.caseId);
    if (this.prepared !== prepared || !item || item.revision !== prepared.caseRevision) throw new DoctorWorkflowError('expired');
    return { path: prepared.path, caseId: preview.caseId, evidenceId: preview.evidenceId };
  }
  async read(request: DoctorWorkflowRead): Promise<DoctorWorkflowReadResult> {
    const parsed = doctorWorkflowReadSchema.safeParse(request);
    if (!parsed.success) return { type: 'unavailable', code: 'invalid' };
    if (this.disposed) return { type: 'unavailable', code: 'unavailable' };
    const req = parsed.data;
    if (req.action === 'snapshot') return { type: 'snapshot', snapshot: this.state };
    if (req.action === 'preview') {
      const preview = this.state.preview;
      if (!preview || !this.prepared || req.previewId !== preview.previewId || req.authorizationRevision !== preview.authorizationRevision)
        return { type: 'unavailable', code: 'expired' };
      try { await this.getApprovedEvidence(req.previewId, req.authorizationRevision); }
      catch (error) { observeCaughtApplicationFailure(error); return { type: 'unavailable', code: 'expired' }; }
      return { type: 'preview', previewId: preview.previewId, summary: this.prepared.summary,
        note: this.prepared.note, details: this.prepared.details, triage: this.prepared.triage };
    }
    const image = this.images.find(item => item.item.id === req.attachmentId);
    if (req.caseId !== this.state.caseId || !image) return { type: 'unavailable', code: 'unauthorized' };
    const generation = this.generation;
    try {
      const bytes = await readFile(image.path);
      if (this.disposed || generation !== this.generation || !this.images.includes(image))
        return { type: 'unavailable', code: 'cancelled' };
      return { type: 'attachment', attachmentId: image.item.id, dataUrl: `data:${image.item.mediaType};base64,${bytes.toString('base64')}` };
    } catch (error) { observeCaughtApplicationFailure(error); return { type: 'unavailable', code: 'unavailable' }; }
  }
  async execute(command: DoctorWorkflowCommand): Promise<DoctorWorkflowSnapshot> {
    const parsed = doctorWorkflowCommandSchema.safeParse(command);
    if (!parsed.success) throw new DoctorWorkflowError('invalid');
    const cmd = parsed.data;
    await this.initialize();
    this.assertRevision(cmd.expectedRevision);
    if (this.cancelling) throw new DoctorWorkflowError('busy');
    if (cmd.action === 'cancel') {
      if (this.committing) throw new DoctorWorkflowError('busy');
      this.cancelling = true;
      try {
      this.generation++;
      await this.stopWorker();
      this.saveController?.abort();
      await this.activeSave?.catch(() => {});
      await this.clearStaging();
      await this.discardPreview();
      for (const image of this.images) await rm(image.path, { force: true });
      this.images = [];
      this.publish({ status: 'cancelled', preview: null, attachments: [], error: null });
      return this.state;
      } finally { this.cancelling = false; }
    }
    if (this.commandBusy || this.imageMutation || ['preparing', 'saving', 'uploading'].includes(this.state.status)) throw new DoctorWorkflowError('busy');
    this.commandBusy = true;
    const commandGeneration = this.generation;
    try {
    if (cmd.action === 'reveal') {
      if (!this.state.savedPath) throw new DoctorWorkflowError('missing');
      this.options.reveal(this.state.savedPath);
      return this.state;
    }
    if (cmd.action === 'save') return await this.save(cmd.previewId, cmd.acceptPartial);
    if (cmd.action === 'removeAttachment') {
      const image = this.images.find(item => item.item.id === cmd.attachmentId);
      if (!image) throw new DoctorWorkflowError('missing');
      this.imageMutation = true;
      try {
        await this.discardPreview();
        await rm(image.path, { force: true });
        this.assertGeneration(commandGeneration);
        this.images = this.images.filter(item => item !== image);
        this.publish({ attachments: this.images.map(item => item.item), preview: null, status: 'idle', error: null });
      } finally { this.imageMutation = false; }
      return this.state;
    }
    const item = await this.options.readCase(cmd.caseId);
    this.assertGeneration(commandGeneration);
    if (!item) throw new DoctorWorkflowError('missing');
    // No asynchronous target resolution may turn a stale command into a new grant.
    this.assertRevision(cmd.expectedRevision);
    if (cmd.action === 'chooseAttachments' || cmd.action === 'addAttachment') {
      this.imageMutation = true;
      const generation = this.generation;
      try {
        await this.resetCase(item.id);
        const paths = cmd.action === 'chooseAttachments' ? await this.options.chooseFiles() : null;
        this.assertGeneration(generation);
        if (paths && paths.length === 0) return this.state;
        let pending: readonly { readonly bytes: Uint8Array; readonly name: string }[] = [];
        if (paths) {
          if (paths.length + this.images.length > LIMITS.attachments) throw new DoctorWorkflowError('attachment_capacity');
          const privateRoot = await realpath(this.options.privateRoot);
          const canonicalPaths: string[] = [];
          for (const path of paths) {
            const canonical = await realpath(path);
            const within = relative(privateRoot, canonical);
            if (!isAbsolute(within) && within !== '..' && !within.startsWith(`..${sep}`)) throw new DoctorWorkflowError('unauthorized');
            canonicalPaths.push(canonical);
          }
          const safeReadRuntime = await this.options.safeReadRuntime?.();
          this.assertGeneration(generation);
          const job: DoctorImageReadJob = { kind: 'read-images', paths: canonicalPaths, privateRoot, safeReadRuntime,
            availableBytes: LIMITS.attachmentsBytes - this.images.reduce((sum, image) => sum + image.item.bytes, 0) };
          const buffers = await this.runWorker(job, generation, result => {
            if (!('images' in result) || result.images.length !== canonicalPaths.length ||
              result.images.some(bytes => !(bytes instanceof Uint8Array) || bytes.byteLength === 0 || bytes.byteLength > LIMITS.attachmentBytes))
              throw new DoctorWorkflowError('unavailable');
            return result.images;
          });
          pending = buffers.map((bytes, index) => ({ bytes, name: basename(paths[index]!) }));
        } else if (cmd.action === 'addAttachment') pending = [{ bytes: cmd.bytes, name: cmd.name }];
        this.assertGeneration(generation);
        await this.addImages(pending, generation);
        return this.state;
      } finally { this.imageMutation = false; }
    }
    return await this.prepare(item, cmd);
    } finally { this.commandBusy = false; }
  }
  private async addImages(buffers: readonly { readonly bytes: Uint8Array; readonly name: string }[], generation: number): Promise<void> {
    if (this.images.length + buffers.length > LIMITS.attachments) throw new DoctorWorkflowError('attachment_capacity');
    const used = this.images.reduce((sum, item) => sum + item.item.bytes, 0);
    const added = buffers.reduce((sum, data) => sum + data.bytes.byteLength, 0);
    if (used + added > LIMITS.attachmentsBytes) throw new DoctorWorkflowError('attachment_capacity');
    const staged: StagedImage[] = [];
    const createdPaths: string[] = [];
    try {
      for (const { bytes: data, name: sourceName } of buffers) {
        this.assertGeneration(generation);
        if (data.byteLength <= 0 || data.byteLength > LIMITS.attachmentBytes) throw new DoctorWorkflowError('attachment_capacity');
        const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
        // Never trust the supplied extension to identify executable/renderable content.
        const mediaType = imageMimeType(bytes) ?? 'application/octet-stream';
        const id = randomUUID();
        const sourceExtension = extname(sourceName).slice(1).toLowerCase();
        const extension = /^[a-z0-9]{1,12}$/.test(sourceExtension) ? `.${sourceExtension}` : '';
        const name = `attachment-${id}${extension}`;
        const path = join(this.options.root, name);
        this.stagingPaths.add(path);
        createdPaths.push(path);
        const writing = (async () => {
          const handle = await open(path, 'wx', 0o600);
          try { await handle.writeFile(bytes); } finally { await handle.close(); }
        })();
        this.stagingWrite = writing;
        try { await writing; } finally { if (this.stagingWrite === writing) this.stagingWrite = undefined; }
        staged.push({ item: { id, name, mediaType, bytes: bytes.length }, path });
        this.assertGeneration(generation);
      }
      this.assertGeneration(generation);
      await this.discardPreview();
      this.assertGeneration(generation);
      this.images.push(...staged);
      for (const image of staged) this.stagingPaths.delete(image.path);
      this.publish({ attachments: this.images.map(item => item.item), preview: null, status: 'idle', error: null, savedPath: null });
    } catch (error) {
      await Promise.all(createdPaths.map(path => rm(path, { force: true })));
      for (const path of createdPaths) this.stagingPaths.delete(path);
      throw error;
    }
  }
  private async prepare(item: DoctorCase, cmd: Extract<DoctorWorkflowCommand, { action: 'prepare' }>): Promise<DoctorWorkflowSnapshot> {
    const generation = ++this.generation;
    await this.resetCase(item.id);
    this.assertGeneration(generation);
    const selected = cmd.attachmentIds.map(id => this.images.find(image => image.item.id === id));
    if (new Set(cmd.attachmentIds).size !== cmd.attachmentIds.length || selected.some(image => !image)) throw new DoctorWorkflowError('unauthorized');
    await this.discardPreview();
    this.assertGeneration(generation);
    this.publish({ status: 'preparing', caseId: item.id, preview: null, savedPath: null, error: null });
    try {
      const attachmentBytes = this.images.reduce((sum, image) => sum + image.item.bytes, 0);
      // Reserve room for ZIP structure, manifest, metadata and existing staged images.
      const eventBudget = Math.min(16 * 1024 * 1024, LIMITS.packageBytes - attachmentBytes * 2 - 8 * 1024 * 1024);
      const { events, issues } = await readDoctorEventEvidence(this.options.read, item, eventBudget, () => this.assertGeneration(generation));
      const resources = cmd.detailGrant ? await this.options.resolveNative(cmd.detailGrant) : [];
      this.assertGeneration(generation);
      const triage = cmd.includeTriage ? await this.options.readTriage?.(item.id) : null;
      if (cmd.includeTriage && !triage) throw new DoctorWorkflowError('missing');
      this.assertGeneration(generation);
      const sample = await this.options.sample?.(item);
      this.assertGeneration(generation);
      for (const issue of sample?.issues ?? []) issues.add(issue);
      const diagnosticSources = await this.options.resolveDiagnosticSources?.(item);
      this.assertGeneration(generation);
      if (cmd.includesSessionHistory && (item.target.kind !== 'session' || !item.evidence.sessionRef ||
        !diagnosticSources?.resources.some(resource => resource.sessionRef === item.evidence.sessionRef)))
        throw new DoctorWorkflowError('unauthorized');
      if (events.some(event => event.name.startsWith('host.') || event.name === 'process.lifecycle')) issues.delete('host_not_covered');
      if (events.some(event => event.name === 'renderer.receipt')) issues.delete('renderer_not_covered');
      const evidenceId = randomUUID();
      const runtime = item.evidence.runtimeRef?.match(/^omp-([\d.]+)-bun-([\d.]+)$/);
      const input: CreateEvidenceBundleInput = {
        caseId: item.id, evidenceId, parentEvidenceId: triage?.inputEvidenceId ?? item.evidenceId, capturedAt: item.createdAt,
        scope: doctorEvidenceScope(item),
        ...(item.target.kind === 'application' && item.target.failure ? { faultAt: item.target.failure.observedAt } : {}),
        environment: { buildRef: item.evidence.buildRef, runtimeRef: item.evidence.runtimeRef ?? 'unknown',
          ompVersion: runtime?.[1] ?? 'unknown', bunVersion: runtime?.[2] ?? 'unknown', platform: process.platform, arch: process.arch },
        events, issues: [...issues],
        ...(sample ? { snapshots: sample.snapshots } : {}),
        ...(cmd.includeNote ? { userNote: { note: item.note, authorized: true } } : {}),
        ...(triage ? { triage: triage.report } : {}),
        grants: { authorizationRevision: this.state.revision, includesNote: cmd.includeNote,
          includesDetails: cmd.detailGrant !== null, includesAttachments: selected.length > 0, includesTriage: cmd.includeTriage,
          includesSessionHistory: cmd.includesSessionHistory,
          ...(cmd.detailGrant ? { detailScopes: resources.map(resource => resource.sessionRef) } : {}) },
      };
      const safeReadRuntime = cmd.detailGrant || diagnosticSources ? await this.options.safeReadRuntime?.() : undefined;
      this.assertGeneration(generation);
      const packed = await this.build({ input, detailGrant: cmd.detailGrant, resources, stagedBytes: attachmentBytes,
        sopText: this.options.sopText, safeReadRuntime, diagnosticSources,
        includesSessionHistory: cmd.includesSessionHistory,
        attachments: selected.map(image => ({ id: image!.item.id, name: image!.item.name, mimeType: image!.item.mediaType, path: image!.path, bytes: image!.item.bytes })) }, generation);
      this.assertGeneration(generation);
      const previewId = randomUUID();
      const directory = join(this.options.root, 'previews', previewId);
      const path = join(directory, 'evidence.zip');
      this.stagingPaths.add(directory);
      const writing = (async () => {
        await mkdir(directory, { recursive: true, mode: 0o700 });
        this.assertGeneration(generation);
        const handle = await open(path, 'wx', 0o600);
        try { await handle.writeFile(packed.zip); await handle.sync(); } finally { await handle.close(); }
      })();
      this.stagingWrite = writing;
      try {
        await writing;
        this.assertGeneration(generation);
      } catch (error) {
        await rm(directory, { recursive: true, force: true });
        throw error;
      } finally {
        if (this.stagingWrite === writing) this.stagingWrite = undefined;
        this.stagingPaths.delete(directory);
      }
      this.prepared = { previewId, incidentIds: packed.manifest.files.flatMap(file => {
        const match = /^desktop\/incidents\/([A-Za-z0-9_-]{1,64})\/manifest\.json$/.exec(file.path);
        return match ? [match[1]!] : [];
      }), filename: bundleFilename(packed.manifest), path, sha256: packed.sha256, bytes: packed.zip.byteLength, caseRevision: item.revision, summary: packed.preview.summaryMarkdown,
        note: packed.preview.authorizedContent.note, details: packed.details, triage: packed.preview.authorizedContent.triage };
      this.publish({ status: 'preview', preview: {
        previewId, caseId: item.id, evidenceId, parentEvidenceId: triage?.inputEvidenceId ?? item.evidenceId,
        authorizationRevision: input.grants!.authorizationRevision!, createdAt: Date.now(),
        files: packed.manifest.files.map(file => ({ path: file.path, bytes: file.size, sha256: file.sha256 })),
        totalBytes: packed.zip.byteLength, issues: packed.manifest.coverage.issues,
        includeNote: cmd.includeNote, includeTriage: cmd.includeTriage, includesSessionHistory: packed.manifest.grants.includesSessionHistory, attachments: cmd.attachmentIds, detailGrant: cmd.detailGrant,
      } });
      return this.state;
    } catch (error) {
      if (generation !== this.generation || this.disposed) throw new DoctorWorkflowError('cancelled');
      const code = error instanceof DoctorWorkflowError ? error.code : 'unavailable';
      this.publish({ status: 'failed', preview: null, error: code });
      throw new DoctorWorkflowError(code, undefined, { cause: error });
    }
  }
  private build(job: DoctorEvidenceJob, generation: number): Promise<{ zip: Uint8Array; sha256: string; manifest: EvidenceBundleResult['manifest']; preview: EvidenceBundleResult['preview']; details: string | null }> {
    return this.runWorker(job, generation, result => {
      if (!('zip' in result) || !(result.zip instanceof Uint8Array) || !/^[a-f0-9]{64}$/.test(result.sha256) || !result.manifest || !result.preview) throw new DoctorWorkflowError('unavailable');
      return { zip: result.zip, sha256: result.sha256, manifest: result.manifest, preview: result.preview, details: result.details };
    });
  }
  private async stopWorker(): Promise<void> {
    const worker = this.worker;
    // Capture the actual termination before reject can clear the active slot.
    // A fixed synchronous reader child may finish its bounded read first; this
    // is not the separate Agent process cancellation/revocation boundary.
    const stopping = worker?.stop();
    worker?.reject(new DoctorWorkflowError('cancelled'));
    await stopping;
  }
  private async clearStaging(): Promise<void> {
    await this.stagingWrite?.catch(() => {});
    const paths = [...this.stagingPaths];
    await Promise.all(paths.map(path => rm(path, { recursive: true, force: true })));
    for (const path of paths) this.stagingPaths.delete(path);
  }
  private runWorker<T>(job: DoctorWorkerJob, generation: number, consume: (result: DoctorWorkerSuccess) => T): Promise<T> {
    this.assertGeneration(generation);
    const thread = new Worker(this.options.workerUrl);
    let stopping: Promise<void> | undefined;
    const stop = () => stopping ??= thread.terminate().then(() => {});
    const { promise, resolve, reject } = Promise.withResolvers<T>();
    let settled = false;
    const timer = setTimeout(() => finish(new DoctorWorkflowError('unavailable')), 30_000);
    const active = { stop, reject: (error: DoctorWorkflowError) => finish(error) };
    const finish = (error?: DoctorWorkflowError, value?: T) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void stop().then(() => {
        if (this.worker === active) this.worker = undefined;
        if (generation !== this.generation || this.disposed) reject(new DoctorWorkflowError('cancelled'));
        else if (error) reject(error);
        else resolve(value!);
      }, () => {
        if (this.worker === active) this.worker = undefined;
        reject(new DoctorWorkflowError('unavailable'));
      });
    };
    this.worker = active;
    thread.once('error', error => finish(new DoctorWorkflowError('unavailable', undefined, { cause: error })));
    thread.once('exit', () => finish(new DoctorWorkflowError('unavailable')));
    thread.once('message', (result: DoctorWorkerResult) => {
      if (generation !== this.generation || this.disposed) return finish(new DoctorWorkflowError('cancelled'));
      if (!result.ok) {
        const code = result.code === 'attachment_capacity' || result.code === 'capacity' || result.code === 'invalid' || result.code === 'missing' || result.code === 'unauthorized' ? result.code : 'unavailable';
        return finish(new DoctorWorkflowError(code, undefined, { cause: workerFailureCause(result.errorChain) }));
      }
      try { finish(undefined, consume(result)); }
      catch (error) { finish(error instanceof DoctorWorkflowError ? error : new DoctorWorkflowError('unavailable', undefined, { cause: error })); }
    });
    try { thread.postMessage(job); } catch (error) { finish(new DoctorWorkflowError('unavailable', undefined, { cause: error })); }
    return promise;
  }
  private async save(previewId: string, acceptPartial: boolean): Promise<DoctorWorkflowSnapshot> {
    const preview = this.state.preview;
    const prepared = this.prepared;
    if (!preview || !prepared || previewId !== preview.previewId) throw new DoctorWorkflowError('expired');
    if (preview.issues.length && !acceptPartial) throw new DoctorWorkflowError('unauthorized');
    const generation = this.generation;
    this.publish({ status: 'saving', error: null });
    try {
      await this.getApprovedEvidence(previewId, preview.authorizationRevision);
      this.assertGeneration(generation);
      const destination = await this.options.chooseSavePath(prepared.filename);
      this.assertGeneration(generation);
      if (!destination) { this.publish({ status: 'preview' }); return this.state; }
      if (!this.options.saveFile) throw new DoctorWorkflowError('unavailable');
      const controller = new AbortController();
      this.saveController = controller;
      const saving = this.options.saveFile({
        source: prepared.path, destination, privateRoot: this.options.privateRoot,
        expectedBytes: prepared.bytes, sha256: prepared.sha256,
      }, {
        signal: controller.signal,
        authorizeCommit: async () => {
          this.assertGeneration(generation);
          await this.getApprovedEvidence(previewId, preview.authorizationRevision);
          this.assertGeneration(generation);
          if (this.prepared !== prepared) throw new DoctorWorkflowError('expired');
          this.committing = true;
        },
      });
      this.activeSave = saving;
      const savedPath = await saving;
      this.assertGeneration(generation);
      this.publish({ status: 'saved', savedPath });
      return this.state;
    } catch (error) {
      if (generation !== this.generation || this.disposed) throw new DoctorWorkflowError('cancelled');
      const code = error instanceof DoctorWorkflowError ? error.code : 'unavailable';
      this.publish({ status: 'preview', error: code });
      throw new DoctorWorkflowError(code, undefined, { cause: error });
    } finally {
      this.committing = false;
      this.saveController = undefined;
      this.activeSave = undefined;
    }
  }
  async dispose(): Promise<void> {
    this.disposed = true; this.generation++;
    await this.stopWorker();
    this.saveController?.abort();
    await this.activeSave?.catch(() => {});
    await this.clearStaging();
    if (this.ready) await this.ready.catch(() => {});
    await rm(this.options.root, { recursive: true, force: true });
    this.prepared = null; this.images = [];
  }
}
