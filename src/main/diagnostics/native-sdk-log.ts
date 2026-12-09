import { isUtf8 } from 'node:buffer';
import { containsDiagnosticCredential } from '../../shared/diagnostics-content.js';

const MAGIC = Buffer.from('LOGG');
const HEADER_BYTES = 16;
// LOGG v1 uses this fixed payload mask for encoding, not for confidentiality.
const PAYLOAD_MASK = Buffer.from('5cafa3a2939f2575ee711305417b90fbcd0f94c84fb3b7de');
const privateKeyBoundary = /-----(BEGIN|END) (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/gi;

function verifiedFrameEnd(data: Buffer, offset: number): number | undefined {
  const payload = offset + HEADER_BYTES;
  if (payload > data.length || data.readUInt32LE(offset + 4) !== 1) return;
  const end = payload + data.readUInt32LE(offset + 8);
  if (end > data.length) return;

  // The SDK uses a rolling 32-bit checksum (sum * 2 + byte). Earlier bytes
  // have zero weight modulo 2^32, keeping resynchronization work bounded.
  let checksum = 0;
  for (let i = Math.max(payload, end - 32); i < end; i++) checksum = (checksum * 2 + data[i]) >>> 0;
  if (checksum === data.readUInt32LE(offset + 12)) return end;
}

/** Return the latest contiguous range of complete LOGG frames in a bounded sample. */
export function nativeSdkLog(data: Buffer, knownNative: boolean, allowPartialStart = false) {
  const startsWithMagic = data.subarray(0, MAGIC.length).equals(MAGIC);
  if (!startsWithMagic && !knownNative && !allowPartialStart) return;

  let start = 0, end = 0;
  let offset = data.indexOf(MAGIC);
  while (offset !== -1) {
    const frameEnd = verifiedFrameEnd(data, offset);
    if (frameEnd === undefined) {
      offset = data.indexOf(MAGIC, offset + 1);
      continue;
    }
    if (offset !== end) start = offset;
    end = frameEnd;
    offset = data.indexOf(MAGIC, end);
  }
  if (end === 0 && !startsWithMagic && !knownNative) return;
  return filterFrames(data.subarray(start, end), end - start < data.length);
}

function filterFrames(data: Buffer, truncated: boolean) {
  let redacted = false, insidePrivateKey = false, keepFrom = 0;
  const kept: Buffer[] = [];
  for (let offset = 0; offset < data.length;) {
    const payload = offset + HEADER_BYTES;
    const end = payload + data.readUInt32LE(offset + 8);
    const decoded = Buffer.from(data.subarray(payload, end));
    for (let i = 0; i < decoded.length; i++) decoded[i] ^= PAYLOAD_MASK[i % PAYLOAD_MASK.length];
    const readable = isUtf8(decoded);
    const text = decoded.toString('utf8');
    let sensitive = insidePrivateKey || containsDiagnosticCredential(text);
    for (const marker of text.matchAll(privateKeyBoundary)) {
      insidePrivateKey = marker[1].toUpperCase() === 'BEGIN';
      sensitive = true;
    }
    if (!readable || sensitive) {
      if (keepFrom < offset) kept.push(data.subarray(keepFrom, offset));
      keepFrom = end;
      truncated ||= !readable;
      redacted ||= sensitive;
    }
    offset = end;
  }
  if (keepFrom === 0) return { data, truncated, redacted };
  if (keepFrom < data.length) kept.push(data.subarray(keepFrom));
  return { data: Buffer.concat(kept), truncated, redacted };
}
