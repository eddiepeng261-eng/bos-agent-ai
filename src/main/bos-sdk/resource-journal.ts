import { z } from "zod";
import { MAX_ATTACHMENTS, attachmentPathSchema } from "../../shared/attachments";
import { createHash, randomUUID } from "node:crypto";
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { readOptionalTextAsync, writeAtomicFileAsync } from "../../infrastructure/atomic-file.js";
import { resourceCommandSchema, type ResourceSubmission, type ResourcePhase } from "../../shared/resource-command";

export const resourcePartSchema = z.object({id: z.string().uuid(), intent: z.boolean().optional(),
  clientId: z.string().optional(), fileIntent: z.boolean().optional(), messageId: z.string().optional()}).strict();
export type ResourcePart = z.infer<typeof resourcePartSchema>;
// Persist the selected references with the manifest before writing the parent.
export const resourcePresentationSchema = z.object({
  text: z.string(), files: z.array(attachmentPathSchema).max(MAX_ATTACHMENTS),
  prepared: z.record(z.string(), z.object({type: z.union([z.literal(1), z.literal(4), z.literal(5)]), fields: z.record(z.string(), z.unknown())})),
  parts: z.array(resourcePartSchema).max(MAX_ATTACHMENTS), links: z.array(resourcePartSchema).max(MAX_ATTACHMENTS),
}).strict();
type ResourcePresentation = z.infer<typeof resourcePresentationSchema>;
export type ResourceJob = { version: 2; scope: string; digest: string; command: ResourceSubmission;
  revision: number; phase: ResourcePhase; code?: string; sessionId?: string;
  files: Record<string, Record<string, string>>; attachmentIds: string[]; parts: ResourcePart[]; links: ResourcePart[];
  presentation?: ResourcePresentation; executionIntent?: boolean; terminalAt?: number };

const jobSchema = z.object({ version: z.literal(2), scope: z.string(), digest: z.string(),
  command: resourceCommandSchema.refine(value => value.name === "resource.submit"),
  revision: z.number().int().nonnegative(),
  phase: z.enum(["accepted", "downloading", "ready", "queued", "sending", "synchronized", "executing", "complete", "failed", "unknown", "cancelled"]),
  code: z.string().optional(), sessionId: z.string().optional(),
  files: z.record(z.string(), z.record(z.string(), z.string())),
  attachmentIds: z.array(z.string().uuid()), parts: z.array(resourcePartSchema).max(MAX_ATTACHMENTS + 1), links: z.array(resourcePartSchema).max(MAX_ATTACHMENTS),
  presentation: resourcePresentationSchema.optional(), executionIntent: z.boolean().optional(), terminalAt: z.number().int().optional(),
}).strict();
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(
    Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]));
  return value;
}

/** Private material journal. Revisions are committed before irreversible effects. */
export class ResourceJournal {
  private readonly writes = new Map<string, Promise<unknown>>();
  constructor(readonly root: string) {}
  copies(job: ResourceJob) {
    return join(this.root, "copies", createHash("sha256").update(job.scope).digest("hex"), job.command.args.submission_id);
  }
  private async serial<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const next = (this.writes.get(key) ?? Promise.resolve()).catch(() => {}).then(operation);
    this.writes.set(key, next);
    try { return await next; }
    finally { if (this.writes.get(key) === next) this.writes.delete(key); }
  }
  private file(scope: string, id: string) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error("invalid_submission_id");
    return join(this.root, `${createHash("sha256").update(scope).digest("hex")}-${id}.json`);
  }
  async load(scope: string, id: string): Promise<ResourceJob | undefined> {
    const raw = await readOptionalTextAsync(this.file(scope, id));
    if (raw === undefined) return undefined;
    const value = jobSchema.parse(JSON.parse(raw)) as ResourceJob;
    if (value.version !== 2 || value.scope !== scope || value.command.args.submission_id !== id ||
        !Number.isSafeInteger(value.revision)) throw new Error("invalid_resource_journal");
    resourceCommandSchema.parse(value.command);
    return value;
  }
  async cleanup(scope: string, active: (id: string) => boolean, now = Date.now()): Promise<void> {
    const prefix = createHash("sha256").update(scope).digest("hex");
    const files = await readdir(this.root).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return []; throw error;
    });
    for (const file of files.filter(value => value.startsWith(`${prefix}-`) && value.endsWith(".json"))) {
      const id = file.slice(prefix.length + 1, -5), job = await this.load(scope, id);
      if (!job || active(id) || !["failed", "cancelled"].includes(job.phase) || !job.terminalAt ||
          now - job.terminalAt < 7 * 24 * 60 * 60 * 1000 || job.parts.some(part => part.intent) ||
          job.executionIntent || job.attachmentIds.length) continue;
      await rm(this.copies(job), {recursive: true, force: true});
      job.files = {}; await this.save(job);
    }
  }
  async findSession(session: string, request: string): Promise<ResourceJob | undefined> {
    if (!/^[a-f0-9-]{36}$/.test(request)) return undefined;
    const files = await readdir(this.root).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return []; throw error;
    });
    for (const file of files.filter(value => value.endsWith(`-${request}.json`))) {
      const raw = await readOptionalTextAsync(join(this.root, file));
      if (raw === undefined) continue;
      const job = jobSchema.parse(JSON.parse(raw)) as ResourceJob;
      if (job.sessionId === session) return job;
    }
    return undefined;
  }
  async save(job: ResourceJob): Promise<void> {
    const encoded = JSON.stringify(jobSchema.parse(job));
    const target = this.file(job.scope, job.command.args.submission_id);
    await this.serial(`write:${target}`, async () => {
      await writeAtomicFileAsync(target, encoded, { flush: true });
    });
  }
  async begin(scope: string, command: ResourceSubmission): Promise<{job: ResourceJob; fresh: boolean}> {
    return this.serial(`begin:${this.file(scope, command.args.submission_id)}`, async () => {
    const digest = createHash("sha256").update(JSON.stringify(canonical({feed: command.feed_id, ...command.args}))).digest("hex");
    const previous = await this.load(scope, command.args.submission_id);
    if (previous) {
      if (previous.digest !== digest) throw new Error("submission_conflict");
      return {job: previous, fresh: false};
    }
    const job: ResourceJob = {version: 2, scope, digest, command, revision: 0, phase: "accepted",
      files: {}, attachmentIds: [], parts: [...command.args.resources.map(group => ({id: group.resource_group_id})),
        {id: command.args.submission_id}], links: command.args.resources.map(() => ({id: randomUUID()}))};
    await this.save(job);
    return {job, fresh: true};
    });
  }
  async transition(job: ResourceJob, phase: ResourcePhase, code?: string) {
    job.phase = phase; job.code = code; job.revision++;
    if (phase === "failed" || phase === "cancelled") job.terminalAt = Date.now();
    await this.save(job);
  }
}
