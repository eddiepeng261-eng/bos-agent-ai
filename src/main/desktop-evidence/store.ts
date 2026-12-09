import { mkdir, rm } from 'node:fs/promises';
import { mkdirSync, realpathSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { EventCapture } from './events.js';
import { captureFile, diskBytes, MiB, names, readJson, safeId, writeJson, type CapturedFile } from './files.js';

export type { BootRecord, UploadReceipt, Incident } from '../../shared/desktop-evidence.js';
import { bootRecordSchema, incidentSchema, isDesktopSdkLogName, type BootRecord, type Incident, type UploadReceipt } from '../../shared/desktop-evidence.js';
export interface DesktopEvidenceOptions {
  userData: string; bootId: string; version: string; now?: () => number;
  beforeFreeze?: () => Promise<unknown>;
  freezeEvents?: (bootId: string, to: number, target: string, previousBoot: boolean) => Promise<EventCapture>;
}
const TOP_LOG = /^(?:desktop(?:-startup)?|main-console|renderer-console|sdk-calls)\.log(?:\.[12])?$/;
const isSdkRotation = (name: string) => name !== 'app.log' && name !== 'sdk.log';
const DAY_MS = 86_400_000;
const MAX_INCIDENTS = 128, MAX_UNSEALED_INCIDENTS = 8;
const PAYLOAD_BYTES = 124 * MiB, INCIDENT_BYTES = 64 * MiB, INCIDENT_HEADROOM_BYTES = 16 * MiB;
const BOOT_BYTES = 64 * MiB, BOOT_RETAIN_BYTES = BOOT_BYTES - 8 * MiB;
const REPORTED_RETENTION_MS = 7 * DAY_MS, UNREPORTED_RETENTION_MS = 14 * DAY_MS, EVENT_RESCUE_WINDOW_MS = DAY_MS;
export class DesktopEvidence {
  readonly root: string;
  readonly bootDirectory: string;
  private readonly now: () => number;
  private ready?: Promise<void>;
  private freezeTail: Promise<void> = Promise.resolve();
  private archiving?: Promise<void>;
  private boot: BootRecord;
  private maintaining = false;
  private textBudget = 0;
  private claimedBytes = 0;
  canStartEventWriter = true;
  canWriteLogs = false;
  reserveLogBytes(bytes: number): boolean {
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > this.textBudget) return false;
    this.textBudget -= bytes; this.claimedBytes += bytes; return true;
  }
  constructor(private readonly options: DesktopEvidenceOptions) {
    if (!safeId(options.bootId)) throw new Error('invalid_boot');
    mkdirSync(options.userData, { recursive: true, mode: 0o700 });
    options.userData = realpathSync(options.userData);
    this.root = join(options.userData, 'host', 'diagnostics-v1');
    this.bootDirectory = join(this.root, 'boots', options.bootId);
    this.now = options.now ?? Date.now;
    this.boot = { version: 1, bootId: options.bootId, build: options.version.slice(0, 64), platform: process.platform, arch: process.arch, openedAt: this.now(), state: 'unsealed' };
  }
  get bootId(): string { return this.options.bootId; }
  initialize(): Promise<void> { return this.ready ??= this.initializeOnce(); }
  private async initializeOnce(): Promise<void> {
    for (const name of ['boots', 'incidents', 'crashes', 'staging']) await mkdir(join(this.root, name), { recursive: true, mode: 0o700 });
    // Attribute the shared SDK source only to the most recently opened old boot.
    const oldBoots = (await names(join(this.root, 'boots'))).filter(safeId);
    const prior: BootRecord[] = [];
    for (const id of oldBoots) {
      try { const boot = bootRecordSchema.parse(readJson(join(this.root, 'boots', id, 'boot.json')));
        if (boot.bootId === id && Number.isSafeInteger(boot.openedAt)) prior.push(boot);
      } catch { /* Unknown materials remain protected. */ }
    }
    prior.sort((a, b) => b.openedAt - a.openedAt);
    const latestUnsealedId = prior[0]?.state === 'unsealed' ? prior[0].bootId : undefined;
    // Reclaim expired or excess historical evidence first so recovery and the new boot are not deadlocked by stale capacity limits.
    await this.maintain(MAX_INCIDENTS - 1, latestUnsealedId ? new Set([latestUnsealedId]) : undefined);
    const remainingPrior = prior.filter(boot => existsSync(join(this.root, 'boots', boot.bootId, 'boot.json')));
    if (remainingPrior[0]?.state === 'unsealed') await this.archiveSdk(remainingPrior[0].bootId);
    // Recovery precedes writer maintenance, SDK initialization and new log writes.
    for (const item of await this.list()) {
      if (item.upload?.status === 'uploading') this.save({ ...item, upload: { ...item.upload, status: 'unknown', at: this.now() } });
      if (item.capture !== 'complete') await this.freeze(this.read(item.id));
    }
    let capturedUnsealed = 0;
    for (const boot of remainingPrior) {
      if (boot.state !== 'unsealed') continue;
      if (capturedUnsealed >= MAX_UNSEALED_INCIDENTS) break;
      capturedUnsealed++;
      await this.captureIncident(boot.bootId, 'unsealed_boot', undefined, this.now());
    }
    const hasPendingEventRescue = (await this.list()).some(item =>
      item.capture !== 'complete' &&
      !item.files.some(file => file.path === 'events.jsonl') &&
      !item.issues.includes('incident_capacity') &&
      this.now() - item.observedAt < EVENT_RESCUE_WINDOW_MS,
    );
    this.canStartEventWriter = !existsSync(join(this.root, 'diagnostics-v1.sqlite')) || !hasPendingEventRescue;
    await this.maintain(MAX_INCIDENTS - 1);
    if (existsSync(this.bootDirectory)) throw new Error('boot_collision');
    await mkdir(this.bootDirectory, { recursive: true, mode: 0o700 });
    writeJson(join(this.bootDirectory, 'boot.json'), this.boot);
    await this.maintainStorage();
  }
  private manifest(id: string): string { if (!safeId(id)) throw new Error('invalid_incident'); return join(this.root, 'incidents', id, 'manifest.json'); }
  private read(id: string): Incident {
    const item = incidentSchema.parse(readJson(this.manifest(id)));
    if (item.version !== 1 || item.id !== id || !safeId(item.bootId) || !Array.isArray(item.files) || !Array.isArray(item.issues)) throw new Error('invalid_incident');
    return item;
  }
  private save(item: Incident): void { writeJson(this.manifest(item.id), incidentSchema.parse(item)); }
  async list(): Promise<Incident[]> {
    const result: Incident[] = [];
    for (const id of (await names(join(this.root, 'incidents'))).filter(safeId).slice(0, MAX_INCIDENTS)) {
      try { result.push(this.read(id)); } catch { /* corrupt files stay local */ }
    }
    return result.sort((a, b) => b.observedAt - a.observedAt);
  }
  async archiveSdk(bootId = this.options.bootId): Promise<void> {
    if (!safeId(bootId)) throw new Error('invalid_boot');
    if (this.archiving) return this.archiving;
    this.archiving = (async () => {
      const source = join(this.options.userData, 'host', 'bos-sdk'), target = join(this.root, 'boots', bootId, 'sdk');
      const files: CapturedFile[] = [], issues: string[] = [];
      const candidates = (await names(source)).filter(isDesktopSdkLogName)
        .sort((a, b) => Number(isSdkRotation(a)) - Number(isSdkRotation(b)));
      let available = Math.max(0, 64 * MiB - 64 * 1024 - await diskBytes(join(this.root, 'boots')) + await diskBytes(target));
      for (const name of candidates.slice(0, 4)) {
        if (available < 2 * MiB) { issues.push('boot_capacity'); break; }
        if (bootId === this.options.bootId && !this.reserveLogBytes(2 * MiB)) { issues.push('boot_capacity'); break; }
        available -= 2 * MiB;
        try { files.push(await captureFile(join(source, name), join(target, name), `sdk/${name}`, 2 * MiB)); }
        catch { issues.push('sdk_source_unavailable'); }
      }
      if (!candidates.length) issues.push('sdk_source_missing');
      if (candidates.length > 4) issues.push('sdk_rotation_limit');
      for (const name of await names(target)) if (isDesktopSdkLogName(name) && !candidates.includes(name))
        await rm(join(target, name), { force: true });
      writeJson(join(this.root, 'boots', bootId, 'sdk-capture.json'), { files, issues, at: this.now() });
    })().finally(() => { this.archiving = undefined; });
    return this.archiving;
  }
  /** One durable incident per boot; repeated symptoms refine it without duplicating cases. */
  incident(reason: Incident['reason'], detail?: string): Promise<void> {
    return this.captureIncident(this.options.bootId, reason, detail, this.now());
  }
  private async captureIncident(bootId: string, reason: Incident['reason'], detail: string | undefined, at: number): Promise<void> {
    let item: Incident;
    try { item = this.read(bootId); if (reason === 'unsealed_boot') return; }
    catch {
      if (readdirSync(join(this.root, 'incidents')).filter(name => safeId(name) && name !== 'overflow.json').length >= MAX_INCIDENTS) {
        const path = join(this.root, 'incidents', 'overflow.json');
        let previous = { count: 0, firstAt: at };
        try { const value = readJson<typeof previous>(path); if (Number.isSafeInteger(value.count) && Number.isSafeInteger(value.firstAt)) previous = value; } catch { /* first overflow */ }
        writeJson(path, { count: Math.min(Number.MAX_SAFE_INTEGER, previous.count + 1), firstAt: previous.firstAt, at, reason, bootId, issue: 'incident_capacity' }); return;
      }
      item = { version: 1, id: bootId, bootId, reason, observedAt: at, from: Math.max(0, at - 15 * 60_000), to: at, capture: 'pending', files: [], issues: [] };
    }
    item.reason = reason;
    if (detail && /^[a-zA-Z0-9_:.-]{1,128}$/.test(detail)) item.detail = detail;
    // A small manifest precedes all asynchronous copying; no Renderer/network is needed.
    this.save(item);
    this.freezeTail = this.freezeTail.catch(() => {}).then(async () => {
      if (bootId === this.options.bootId) { await this.options.beforeFreeze?.().catch(() => {}); await this.archiveSdk(bootId).catch(() => {}); }
      await this.freeze(this.read(bootId));
    });
    await this.freezeTail;
  }
  private async freeze(item: Incident): Promise<void> {
    const dir = join(this.root, 'incidents', item.id, 'evidence'), boot = join(this.root, 'boots', item.bootId);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    let available = Math.max(0, Math.min(INCIDENT_BYTES - await diskBytes(dir), PAYLOAD_BYTES - await diskBytes(join(this.root, 'incidents')) - await diskBytes(join(this.root, 'crashes'))));
    if (available < INCIDENT_HEADROOM_BYTES) {
      await this.reclaimIncidents(MAX_INCIDENTS, PAYLOAD_BYTES - INCIDENT_HEADROOM_BYTES, new Set([item.id, this.options.bootId]));
      available = Math.max(0, Math.min(INCIDENT_BYTES - await diskBytes(dir), PAYLOAD_BYTES - await diskBytes(join(this.root, 'incidents')) - await diskBytes(join(this.root, 'crashes'))));
    }
    const issues = new Set<string>(item.issues.filter(issue => !['events_unavailable', 'source_missing', 'incident_capacity'].includes(issue)));
    const candidates = ['boot.json', 'sdk-capture.json', ...(await names(boot)).filter(name => TOP_LOG.test(name)),
      ...(await names(join(boot, 'sdk'))).filter(isDesktopSdkLogName).map(name => `sdk/${name}`),
      ...(await names(join(boot, 'omp'))).filter(name => /^stderr\.log(?:\.[12])?$/.test(name)).map(name => `omp/${name}`)];
    for (const path of [...new Set(candidates)].slice(0, 48)) {
      if (item.files.some(file => file.path === path)) continue;
      if (available < 4096) { issues.add('incident_capacity'); break; }
      try {
        const file = await captureFile(join(boot, path), join(dir, path), path, Math.min(available, 2 * MiB));
        item.files.push(file); available -= file.bytes;
        if (file.truncated) issues.add('source_tail_limited');
        if (file.changed) issues.add('source_changed');
      } catch { issues.add('source_missing'); }
    }
    if (!item.files.some(file => file.path === 'events.jsonl')) {
      if (!this.options.freezeEvents) issues.add('events_unavailable');
      else if (available < 4 * MiB) issues.add('incident_capacity');
      else {
        const temp = join(this.root, 'staging', `events-${item.id}.jsonl`);
        try {
        const capture = await this.options.freezeEvents(item.bootId, item.to, temp, item.reason === 'unsealed_boot');
        item.from = capture.from; item.to = capture.to;
        if (capture.limited) issues.add('events_limited');
        if (capture.empty) issues.add('events_missing');
        const file = await captureFile(temp, join(dir, 'events.jsonl'), 'events.jsonl', 4 * MiB);
        item.files.push(file); await rm(temp, { force: true });
        } catch { issues.add('events_unavailable'); }
        finally { await rm(temp, { force: true }).catch(() => {}); }
      }
    }
    item.issues = [...issues].slice(0, 32);
    // Truncation and an empty event window describe a finished bounded capture.
    // Only missing inputs/capacity require recovery and protection of the source boot.
    item.capture = ['source_missing', 'events_unavailable', 'incident_capacity'].some(issue => issues.has(issue)) ? 'partial' : 'complete';
    const latest = this.read(item.id);
    this.save({ ...item, ...(latest.caseId ? { caseId: latest.caseId } : {}), ...(latest.upload ? { upload: latest.upload } : {}) });
  }
  async linkCase(id: string, caseId: string): Promise<void> { const item = this.read(id); if (!item.caseId) { item.caseId = caseId; this.save(item); } }
  async receipt(id: string, upload: UploadReceipt): Promise<void> { const item = this.read(id); item.upload = { ...upload, at: this.now() }; this.save(item); }
  async seal(signal?: AbortSignal): Promise<void> {
    await this.freezeTail;
    if (signal?.aborted) return;
    this.boot = { ...this.boot, state: 'sealed', closedAt: this.now() };
    writeJson(join(this.bootDirectory, 'boot.json'), this.boot);
  }
  async maintainStorage(): Promise<void> {
    if (this.maintaining) return; this.maintaining = true;
    try {
      await this.freezeTail.catch(() => {}); await this.maintain(MAX_INCIDENTS, new Set([this.options.bootId]));
      const claimedBefore = this.claimedBytes;
      const storedBytes = await diskBytes(join(this.root, 'boots'));
      this.textBudget = Math.max(0, BOOT_BYTES - 64 * 1024 - storedBytes - (this.claimedBytes - claimedBefore));
      this.canWriteLogs = this.textBudget > 0;
    }
    finally { this.maintaining = false; }
  }
  private async evictIncident(item: Incident): Promise<number> {
    const incidentPath = join(this.root, 'incidents', item.id);
    const freed = await diskBytes(incidentPath);
    await rm(incidentPath, { recursive: true, force: true });
    if (item.bootId !== this.options.bootId && safeId(item.bootId)) {
      const bootPath = join(this.root, 'boots', item.bootId);
      try {
        const boot = bootRecordSchema.parse(readJson(join(bootPath, 'boot.json')));
        if (boot.state === 'unsealed') await rm(bootPath, { recursive: true, force: true });
      } catch { /* Boot already removed or unreadable; preserve unknown files. */ }
    }
    return freed;
  }
  private async reclaimIncidents(maxCount: number, targetPayload: number, protectIds?: ReadonlySet<string>): Promise<void> {
    const incidents = await this.list();
    const removed = new Set<string>();
    const protectedItem = (item: Incident): boolean => Boolean(protectIds?.has(item.id) || protectIds?.has(item.bootId));
    for (const item of incidents) {
      if (protectedItem(item)) continue;
      const expired = item.upload?.status === 'reported'
        ? this.now() - (item.upload.at ?? item.observedAt) > REPORTED_RETENTION_MS
        : this.now() - item.observedAt > UNREPORTED_RETENTION_MS;
      if (!expired) continue;
      await this.evictIncident(item);
      removed.add(item.id);
    }
    let keptUnsealed = 0;
    for (const item of incidents) {
      if (removed.has(item.id) || item.reason !== 'unsealed_boot') continue;
      if (keptUnsealed < MAX_UNSEALED_INCIDENTS || protectedItem(item)) { keptUnsealed++; continue; }
      await this.evictIncident(item);
      removed.add(item.id);
    }
    const remaining = incidents.filter(item => !removed.has(item.id));
    let payload = await diskBytes(join(this.root, 'incidents')) + await diskBytes(join(this.root, 'crashes'));
    if (payload <= targetPayload && remaining.length <= maxCount) return;
    const priority = (item: Incident): number =>
      item.upload?.status === 'reported' ? 0 : item.reason === 'unsealed_boot' ? 1 : 2;
    const candidates = remaining
      .filter(item => !protectedItem(item))
      .sort((a, b) => priority(a) - priority(b) || a.observedAt - b.observedAt);
    let count = remaining.length;
    for (const item of candidates) {
      if (payload <= targetPayload && count <= maxCount) break;
      payload = Math.max(0, payload - await this.evictIncident(item));
      count--;
    }
  }
  private async maintain(maxIncidents = MAX_INCIDENTS - 1, protectIds?: ReadonlySet<string>): Promise<void> {
    await this.reclaimIncidents(maxIncidents, PAYLOAD_BYTES - INCIDENT_HEADROOM_BYTES, protectIds);
    const incidents = await this.list();
    const boots: BootRecord[] = [];
    for (const id of (await names(join(this.root, 'boots'))).filter(safeId)) {
      try { boots.push(bootRecordSchema.parse(readJson(join(this.root, 'boots', id, 'boot.json')))); } catch { /* preserve uncertain source */ }
    }
    boots.sort((a, b) => b.openedAt - a.openedAt);
    let total = await diskBytes(join(this.root, 'boots'));
    for (const [index, boot] of [...boots.entries()].reverse()) {
      const incident = incidents.find(item => item.bootId === boot.bootId);
      const protectedSource = Boolean(protectIds?.has(boot.bootId)) || (
        boot.state === 'unsealed' &&
        incident !== undefined &&
        incident.capture !== 'complete' &&
        !incident.issues.includes('incident_capacity') &&
        this.now() - boot.openedAt < EVENT_RESCUE_WINDOW_MS
      );
      if (
        boot.bootId === this.options.bootId ||
        !safeId(boot.bootId) ||
        protectedSource ||
        (index < 8 && this.now() - boot.openedAt < REPORTED_RETENTION_MS && total <= BOOT_RETAIN_BYTES)
      ) continue;
      const path = join(this.root, 'boots', boot.bootId); total -= await diskBytes(path); await rm(path, { recursive: true, force: true });
    }
  }
}
