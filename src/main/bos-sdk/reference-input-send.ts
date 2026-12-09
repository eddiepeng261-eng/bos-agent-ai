import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { encodeInputFiles, encodeInputMessage, encodeInputMessageV2, MAX_SDK_UPLOAD_BYTES } from "../../shared/sdk-input-message";
import type { LocalRecord, PreparedMedia } from "./local-resource-sync";
import { ResourceMessageWriter, type ResourceMessageSdk } from "./resource-message-writer";
import { sdkReferenceRanges } from "./input-presentation";

type Options = {
  record: LocalRecord; directory: string; sdk: ResourceMessageSdk;
  /** Decimal PC device identity; required only when the input references a folder. */
  deviceId: string | null;
  save(): Promise<void>; current(): void; backgroundCurrent(): void;
  submissionStarted?(): void;
  prepare(file: LocalRecord["input"]["files"][number], directory: string, reference?: boolean): Promise<PreparedMedia>;
  track(operation: Promise<void>): void;
};

/** The small input message owns the reply parent; media delivery has a separate lifetime. */
export async function sendReferenceInput(options: Options): Promise<string> {
  const {record, sdk, save, current} = options;
  const input = record.input, writer = new ResourceMessageWriter(sdk);
  const context = {feed: input.feed, submission: record.submission, parts: record.parts, save};
  const anchorIndex = input.files.length;
  const parent = await writer.write({ ...context, submissionStarted: options.submissionStarted, inputExt: {
    bosagent_send_id: input.key,
    ...(input.referenceRanges ? { bosagent_reference_ranges: sdkReferenceRanges(input.referenceRanges) } : {}),
  } }, anchorIndex, 0, {text: encodeManifest()}, current);
  if (record.phase === "complete") return parent;

  /**
   * Folders share the ordered item list with the files of the same input and
   * never produce an upload part. A folder input without a PC identity cannot
   * be encoded, so the caller keeps its draft instead of sending V1.
   */
  function encodeManifest(): string {
    const folders = input.folders ?? [];
    if (!folders.length)
      return encodeInputMessage({
        version: 1, submission_id: record.submission, text: input.text,
        files: input.files.map(({id, name, size}) => ({id, name, size})),
      });
    if (!options.deviceId) throw new Error("尚未取得电脑身份，文件夹引用暂不可同步。");
    return encodeInputMessageV2({
      version: 2, submission_id: record.submission, pc_device_id: options.deviceId,
      text: input.text,
      items: [
        ...input.files.map(({id, name, size}) => ({id, kind: "file" as const, name, size})),
        ...folders.map(({id, name, access}) => ({id, kind: "folder" as const, name, access})),
      ],
    });
  }
  const operation = upload().catch(async () => {
    record.phase = record.parts.some(part => part.intent && !part.messageId) ||
      record.links?.some(part => part.intent && !part.messageId) ? "unknown" : "failed";
    record.terminalAt = Date.now();
    await save();
  });
  options.track(operation);
  return parent;

  async function upload() {
    const check = options.backgroundCurrent;
    let failed = false;
    record.links ??= input.files.map(() => ({id: randomUUID()}));
    for (let i = 0; i < input.files.length; i++) {
      check();
      const file = input.files[i];
      // This is the upload budget, not a comparison with the originally selected size.
      if (file.size > MAX_SDK_UPLOAD_BYTES) continue;
      try {
        const info = await stat(file.path);
        if (!info.isFile()) throw new Error("resource_unavailable");
        if (info.size > MAX_SDK_UPLOAD_BYTES) continue;
        let media = record.prepared[i];
        if (!media) {
          media = await options.prepare({...file, size: info.size}, join(options.directory, `media-${i}`), true);
          record.prepared[i] = media;
          await save();
        }
        const message = await writer.write({...context, replyTo: parent}, i, media.type, media.fields, check);
        const row = (await sdk.history.load(input.feed)).find(value => value.id === message);
        check();
        if (!row || row.status !== 0) throw new Error("resource_unconfirmed");
        const content = typeof row.content === "string" ? JSON.parse(row.content) : row.content;
        record.remote ??= {};
        record.remote[file.id] = {messageId: message, content};
        await save();
        await writer.write({...context, parts: [record.links[i]], replyTo: parent}, 0, 0, {
          text: encodeInputFiles({version: 1, submission_id: record.submission, parent_id: parent,
            files: [{id: file.id, message_id: message, type: media.type}]}),
        }, check);
      } catch {
        failed = true;
        // Other files in the same input can still become available on App.
      }
    }
    check();
    record.phase = failed ? record.parts.some(part => part.intent && !part.messageId) ||
      record.links.some(part => part.intent && !part.messageId) ? "unknown" : "failed" : "complete";
    if (failed) record.terminalAt = Date.now();
    await save();
  }
}
