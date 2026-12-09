import { receiptDeliveryHistory } from "./receipt-delivery-history";
import { deliveredFileIdentity } from "./delivered-file-identity";
import { sendReferenceInput } from "./reference-input-send";
import { generatedImageSourceSchema } from "../../shared/generated-image";
import type { DiagnosticsFields } from "../../shared/diagnostics";
import { isDiagnosticCancellation } from "../../shared/diagnostics-failure";
import { deliveryIdentitySchema, encodeDeliveryMessage } from "../../shared/sdk-delivery-message";
import { ownsResourceMessage } from "./resource-message-identity";
import { localResourceHistory } from "./local-resource-history";
import type { HistoryEntry } from "../../shared/workspace";
import type { SdkMessageView } from "./message-history";
import { createHash, randomUUID } from "node:crypto";
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { readOptionalTextAsync, writeAtomicFileAsync } from "../../infrastructure/atomic-file.js";
import { z } from "zod";
import { conversationReferenceRangesSchema } from "../../shared/composer-shortcuts";
import { MAX_ATTACHMENTS, attachmentPathSchema, folderAttachmentSchema, type AttachmentPath } from "../../shared/attachments";
import { resourcePartSchema, type ResourcePart } from "./resource-journal";
import { ResourceMessageWriter, type ResourceMessageSdk } from "./resource-message-writer";
export type PreparedMedia = {type: 1 | 4 | 5; fields: Record<string, unknown>};
const inputSchema = z.object({session: z.string().uuid(), key: z.string().min(1), feed: z.string().min(1),
  referenceRanges: conversationReferenceRangesSchema.optional(),
  reference: z.boolean().optional(), delivery: deliveryIdentitySchema.optional(), text: z.string(), files: z.array(attachmentPathSchema.extend({sourcePath: z.string().min(1).max(4096).optional(), sha256: z.string().regex(/^[a-f0-9]{64}$/).optional(), generatedImage: generatedImageSourceSchema.optional()})).max(MAX_ATTACHMENTS),
  // Folder references are ordered after the files of the same input and never
  // enter the upload flow; only their metadata reaches the manifest.
  folders: z.array(folderAttachmentSchema).max(MAX_ATTACHMENTS).optional(),
  sender: z.string().optional(), replyTo: z.string().optional()}).strict()
  .refine(input => input.files.length + (input.folders?.length ?? 0) >= 1)
  .refine(input => !input.delivery ||
  (input.sender === "10000" && !!input.replyTo && input.replyTo !== "0" && !input.text.trim() && !input.folders?.length));
export type LocalResourceInput = z.infer<typeof inputSchema>;
const recordSchema = z.object({version: z.literal(2), scope: z.string(), fingerprint: z.string(), submission: z.string().uuid(),
  input: inputSchema, parts: z.array(resourcePartSchema).min(1).max(MAX_ATTACHMENTS + 1),
  prepared: z.array(z.object({type: z.union([z.literal(1), z.literal(4), z.literal(5)]), fields: z.record(z.string(), z.unknown())}).nullable().default(null)),
  links: z.array(resourcePartSchema).max(MAX_ATTACHMENTS).optional(),
  remote: z.record(z.string(), z.object({messageId: z.string(), content: z.record(z.string(), z.unknown())})).optional(),
  phase: z.enum(["preparing", "sending", "complete", "failed", "unknown"]), createdAt: z.number().optional(), updatedAt: z.number(), terminalAt: z.number().optional()}).strict();
export type LocalRecord = z.infer<typeof recordSchema>;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Direct SDK sends with private durable intent; retrying transport never invokes OMP. */
export class LocalResourceSync {
  private readonly uploads = new Map<string, Promise<void>>();
  private readonly pending = new Map<string, {fingerprint: string; operation: Promise<string>}>();
  constructor(private readonly options: {sdk: ResourceMessageSdk; root: string;
    identity?(): string | null; changed?(session: string, feed: string): void;
    /** Decimal PC device identity required by the V2 folder manifest. */
    deviceId?(): string | null;
    /** Folder ids whose private local mapping is no longer valid for the session. */
    folderMappings?(session: string, ids: string[]): Promise<string[]>;
    uploadFailed?(session: string, operationId: string, unknown: boolean): void;
    failure?(session: string, fields: DiagnosticsFields["host.failure"]): void;
    prepare(file: AttachmentPath, directory: string, reference?: boolean): Promise<PreparedMedia>}) {}
  scope(): string { const value = this.options.identity ? this.options.identity() : "local";
    if (!value) throw new Error("binding_unavailable"); return value; }
  private directory(scope: string, identity?: string) {return join(this.options.root, digest(scope), ...(identity ? [identity] : []));}
  private async save(directory: string, record: LocalRecord) {
    record.updatedAt = Date.now();
    await writeAtomicFileAsync(join(directory, "record.json"), JSON.stringify(recordSchema.parse(record)), { flush: true });
    try {this.options.changed?.(record.input.session, record.input.feed);} catch { /* Observers cannot change a durable transfer result. */ }
  }
  private async read(directory: string): Promise<LocalRecord | undefined> {
    const raw = await readOptionalTextAsync(join(directory, "record.json"));
    return raw === undefined ? undefined : recordSchema.parse(JSON.parse(raw));
  }
  private async records(scope: string) {
    const directory = this.directory(scope);
    const entries = await readdir(directory, {withFileTypes: true}).catch((error: NodeJS.ErrnoException) => {if (error.code === "ENOENT") return []; throw error;});
    const results: {id: string; directory: string; record: LocalRecord}[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^[a-f0-9]{64}$/.test(entry.name)) continue;
      const path = join(directory, entry.name), record = await this.read(path);
      if (record?.scope === scope) results.push({id: entry.name, directory: path, record});
    }
    return results;
  }
  async history(session: string, feed: string, rows: readonly SdkMessageView[]) {
    const scope = this.options.identity ? this.options.identity() : "local";
    if (!scope) return localResourceHistory(rows, []);
    const records = (await this.records(scope)).filter(({record}) => record.input.session === session &&
      this.options.sdk.feedIds.resolve(record.input.feed) === this.options.sdk.feedIds.resolve(feed));
    if (scope !== this.scope()) throw new Error("binding_changed");
    // A reference input writes its manifest as the SDK message itself, so its
    // receipt is the only local source for the card when the SDK row cannot be
    // projected. Both kinds share one receipt set; the history keeps the SDK
    // card whenever that row did project.
    const entries = localResourceHistory(rows, records.filter(({record}) => !record.input.sender).map(({record, id}) => ({...record,
      phase: !this.pending.has(`${scope}:${id}`) && !this.uploads.has(`${scope}:${id}`) && ["preparing", "sending"].includes(record.phase)
        ? record.parts.some(part => part.intent && !part.messageId) ? "unknown" : "failed" : record.phase})));
    const enriched = await deliveredFileIdentity(receiptDeliveryHistory(entries, records.map(({record}) => record), rows), records.map(({record}) => record), rows);
    if (scope !== this.scope()) throw new Error("binding_changed");
    return this.options.folderMappings ? this.markFolderMappings(session, enriched) : enriched;
  }
  /**
   * A history card keeps its folder metadata from the manifest, but a lost
   * local mapping must be visible instead of pretending the path still works.
   */
  private async markFolderMappings(session: string, entries: HistoryEntry[]): Promise<HistoryEntry[]> {
    const ids = [...new Set(entries.flatMap(entry => (entry.folders ?? []).map(folder => folder.id)))];
    if (!ids.length) return entries;
    let missing: string[];
    try {missing = (await this.options.folderMappings!(session, ids)) ?? [];}
    catch {missing = ids;}
    if (!missing.length) return entries;
    const gone = new Set(missing);
    return entries.map(entry => {
      const unavailable = (entry.folders ?? []).map(folder => folder.id).filter(id => gone.has(id));
      return unavailable.length ? {...entry, unavailableFolders: unavailable} : entry;
    });
  }
  /** Confirmed SDK media owns presentation, including subsequent SDK deletion. */
  async generatedImageDeliveries(session: string, feed: string): Promise<Set<string>> {
    const scope = this.scope(), delivered = new Set<string>();
    for (const {record} of await this.records(scope)) {
      if (record.input.session !== session || record.input.sender !== "10000" || !record.input.delivery ||
          this.options.sdk.feedIds.resolve(record.input.feed) !== this.options.sdk.feedIds.resolve(feed)) continue;
      record.input.files.forEach((file, index) => {
        const message = record.parts[index]?.messageId;
        if (file.generatedImage && message)
          delivered.add(`${file.generatedImage.entryId}:${file.generatedImage.index}`);
      });
    }
    if (scope !== this.scope()) throw new Error("binding_changed");
    return delivered;
  }
  /** Resolve registered local media tied to an actual SDK message. */
  async mediaResource(session: string, feed: string, row: SdkMessageView, thumbnail: boolean): Promise<{path: string; sourcePath?: string} | undefined> {
    const scope = this.scope();
    for (const {record} of await this.records(scope)) {
      if (scope !== this.scope()) throw new Error("binding_changed");
      if (record.input.session !== session ||
          this.options.sdk.feedIds.resolve(record.input.feed) !== this.options.sdk.feedIds.resolve(feed) ||
          (record.input.sender ? row.sender_id !== record.input.sender : row.is_me !== 1)) continue;
      const index = record.parts.findIndex(part => ownsResourceMessage(row, record.submission, part));
      const media = record.prepared[index];
      if (!media || media.type !== row.message_type_id) continue;
      const fields = media.fields;
      const path = media.type === 5 ? fields.file_path : media.type === 4 && !thumbnail
        ? fields.video_path : (media.type === 4 ? fields.image_path : fields.file_path);
      const value = Array.isArray(path) ? path[thumbnail ? 1 : 0] : path;
      return typeof value === "string" ? {path: value,
        ...(record.input.sender === "10000" && record.input.files[index]?.sourcePath ? {sourcePath: record.input.files[index].sourcePath} : {})} : undefined;
    }
    if (scope !== this.scope()) throw new Error("binding_changed");
    return undefined;
  }
  async list(session: string) {
    const scope = this.scope();
    const rows = (await this.records(scope)).filter(({record}) => record.input.session === session && record.input.sender === "10000");
    for (const row of rows) {
      if (!this.pending.has(`${scope}:${row.id}`) && ["preparing", "sending"].includes(row.record.phase)) {
        row.record.phase = row.record.parts.some(part => part.intent && !part.messageId) ? "unknown" : "failed";
        row.record.terminalAt = Date.now(); await this.save(row.directory, row.record);
      }
    }
    if (scope !== this.scope()) throw new Error("binding_changed");
    return rows.sort((a,b) => b.record.updatedAt - a.record.updatedAt).slice(0, 20).map(({id, record}) => ({id,
      phase: record.phase, names: record.input.files.map(file => file.name), updatedAt: record.updatedAt}));
  }
  async retry(session: string, id: string, current: () => void): Promise<void> {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new Error("invalid_delivery");
    const scope = this.scope(), record = await this.read(this.directory(scope, id));
    current();
    if (scope !== this.scope() || !record || record.scope !== scope || record.input.session !== session || record.input.sender !== "10000")
      throw new Error("delivery_unavailable");
    await this.send(record.input, current);
  }
  async cleanup(scope = this.scope(), now = Date.now()) {
    for (const {id, directory, record} of await this.records(scope)) {
      if (record.input.reference || this.pending.has(`${scope}:${id}`) || record.phase !== "failed" || !record.terminalAt ||
          now - record.terminalAt < 7 * 86400000 || record.parts.some(part => part.intent)) continue;
      // Only this transfer's generated copies. Session inputs and SDK caches remain owned elsewhere.
      for (let i = 0; i < record.input.files.length; i++) await rm(join(directory, `media-${i}`), {recursive: true, force: true});
      record.prepared = []; await this.save(directory, record);
    }
  }
  async flushUploads(): Promise<void> { await Promise.all([...this.uploads.values()]); }
  send(raw: LocalResourceInput, current: () => void, submissionStarted?: () => void): Promise<string> {
    const input = inputSchema.parse(raw), scope = this.scope();
    const identity = digest([input.session, input.key, input.sender]), key = `${scope}:${identity}`, fingerprint = digest(input);
    const pending = this.pending.get(key);
    if (pending) return pending.fingerprint === fingerprint ? pending.operation : Promise.reject(new Error("submission_conflict"));
    const check = () => {current(); if (scope !== this.scope()) throw new Error("binding_changed");};
    const operation = this.perform(scope, identity, input, check, submissionStarted);
    this.pending.set(key, {fingerprint, operation});
    void operation.finally(() => this.pending.delete(key)).catch(() => {});
    return operation;
  }
  private async perform(scope: string, identity: string, input: LocalResourceInput, current: () => void, submissionStarted?: () => void): Promise<string> {
    await this.cleanup(scope);
    const directory = this.directory(scope, identity), fingerprint = digest(input);
    let record = await this.read(directory);
    if (record && (record.scope !== scope || record.fingerprint !== fingerprint)) throw new Error("submission_conflict");
    if (!record) {
      const parts: ResourcePart[] = input.files.map(() => ({id: randomUUID()}));
      if (input.text.trim() || input.delivery || input.reference) parts.push({id: randomUUID()});
      record = {version: 2, scope, fingerprint, submission: randomUUID(), input, parts, prepared: [], phase: "preparing", createdAt: Date.now(), updatedAt: Date.now()};
    }
    const value = record, save = () => this.save(directory, value);
    let boundary: "resource_prepare" | "sdk_delivery" = input.reference ? "sdk_delivery" : "resource_prepare";
    try {
      current();
      if (input.reference) {
        const key = `${scope}:${identity}`;
        if (this.uploads.has(key)) {
          submissionStarted?.();
          return value.parts[input.files.length].messageId!;
        }
        value.phase = value.phase === "complete" ? "complete" : "sending"; await save();
        return await sendReferenceInput({record: value, directory, sdk: this.options.sdk, save, current, submissionStarted,
          deviceId: this.options.deviceId ? this.options.deviceId() : null,
          backgroundCurrent: () => {if (scope !== this.scope()) throw new Error("binding_changed");},
          prepare: this.options.prepare, track: operation => {
            this.uploads.set(key, operation);
            void operation.then(() => {
              if (value.phase === "failed" || value.phase === "unknown") {
                try {this.options.uploadFailed?.(input.session, value.submission, value.phase === "unknown");} catch { /* Isolate diagnostics. */ }
              }
            }).catch(() => undefined).finally(() => {
              if (this.uploads.get(key) === operation) this.uploads.delete(key);
            });
          }});
      }
      await save();
      // Freeze AI deliverables and cross-device inputs before their first visible message.
      for (let i = value.prepared.length; i < input.files.length; i++) {
        current(); value.prepared.push(await this.options.prepare(input.files[i], join(directory, `media-${i}`))); await save();
      }
      value.phase = "sending"; await save();
      boundary = "sdk_delivery";
      const writer = new ResourceMessageWriter(this.options.sdk);
      for (let i = 0; i < value.parts.length; i++) {
        current(); const media = value.prepared[i];
        await writer.write({feed: input.feed, submission: value.submission, parts: value.parts,
          sender: input.sender, replyTo: input.replyTo, save}, i, media?.type ?? 0, media?.fields ?? {text: input.delivery ? encodeDeliveryMessage({version: 1,
            delivery_id: value.submission, ...input.delivery, files: value.prepared.map((file, index) => ({
              message_id: value.parts[index].messageId!, type: file!.type}))}) : input.text}, current);
      }
      value.phase = "complete"; await save();
      return value.parts[input.text.trim() ? value.parts.length - 1 : 0].messageId!;
    } catch (error) {
      value.phase = value.parts.some(part => part.intent && !part.messageId) ? "unknown" : "failed";
      value.terminalAt = Date.now(); await save();
      const reasonCode = boundary === "resource_prepare" && error instanceof Error &&
        (error.message === "image_decode_failed" || error.message === "image_decode_timeout") ? error.message : "unknown";
      try {if (!isDiagnosticCancellation(error) && !(error instanceof Error && ["delivery_cancelled", "binding_changed"].includes(error.message))) this.options.failure?.(input.session, {operationId: value.submission, boundary,
        outcome: value.phase === "unknown" ? "outcome_unknown" : "failed", reasonCode});} catch { /* Diagnostics cannot change the transfer result. */ }
      throw error;
    } finally {try {this.options.changed?.(input.session, input.feed);} catch { /* Isolate UI notifications. */ }}
  }
}
