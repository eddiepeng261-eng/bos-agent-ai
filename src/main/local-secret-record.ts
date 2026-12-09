import { createHash } from "node:crypto";

export type SecretKind = "credential" | "model-oauth";
export type SecretState = "live" | "tombstone";
export type SecretMetadata = Readonly<Record<string, boolean | string | number>>;
export type RecordHeader = {
  version: 1; kind: SecretKind; ref: string; revision: number; state: SecretState;
  metadata: SecretMetadata; nonce: string; ciphertext: string; tag: string;
};
export type SecretRecordMetadata = Pick<RecordHeader, "kind" | "ref" | "revision" | "state" | "metadata">;

export function aad(record: Pick<RecordHeader, "version" | "kind" | "ref" | "revision" | "state" | "metadata">): Buffer {
  return Buffer.from(JSON.stringify([record.version, record.kind, record.ref, record.revision, record.state, record.metadata]));
}
export function publicMetadata(record: RecordHeader): SecretRecordMetadata {
  return { kind: record.kind, ref: record.ref, revision: record.revision, state: record.state, metadata: record.metadata };
}
export function validRef(value: unknown): value is string { return typeof value === "string" && value.length > 0 && value.length <= 256 && !/[\u0000-\u001f]/.test(value); }
export function validMetadata(value: unknown): value is SecretMetadata {
  return isRecord(value) && Object.entries(value).length <= 16 && Object.entries(value).every(([key, item]) => /^[a-z][a-zA-Z0-9]{0,31}$/.test(key) &&
    (typeof item === "boolean" || (typeof item === "string" && item.length <= 128) || (typeof item === "number" && Number.isSafeInteger(item))));
}
function isBase64(value: unknown, length: number): value is string { return typeof value === "string" && Buffer.from(value, "base64").length === length && Buffer.from(value, "base64").toString("base64") === value; }
function isRecord(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === "object" && !Array.isArray(value); }
function isKind(value: unknown): value is SecretKind { return value === "credential" || value === "model-oauth"; }
export function isRecordHeader(value: unknown): value is RecordHeader {
  return isRecord(value) && value.version === 1 && isKind(value.kind) && validRef(value.ref) &&
    typeof value.revision === "number" && Number.isSafeInteger(value.revision) && value.revision >= 0 &&
    (value.state === "live" || value.state === "tombstone") && validMetadata(value.metadata) &&
    isBase64(value.nonce, 12) && isBase64(value.tag, 16) && typeof value.ciphertext === "string" &&
    /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value.ciphertext);
}

/** A readable directory can contain both healthy and unreadable records. */
export class PartialSecretListingError extends Error {
  constructor(readonly records: readonly SecretRecordMetadata[], readonly unavailableRecordIds: readonly string[]) {
    super("Some credential record headers could not be read");
  }
}

export function secretRecordId(kind: SecretKind, ref: string): string {
  return createHash("sha256").update(kind).update("\0").update(ref).digest("hex");
}
