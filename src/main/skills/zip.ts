import { crc32, inflateRawSync } from "node:zlib";
import {
  PACKAGE_MAX_BYTES,
  PACKAGE_MAX_FILES,
  safeResourcePath,
} from "./files";

/** Bounded, non-executing ZIP reader. No links, ZIP64, duplicate paths or traversal. */
export function readSkillZip(buffer: Buffer): Map<string, Buffer> {
  if (buffer.length > PACKAGE_MAX_BYTES || buffer.length < 22)
    throw new Error("Invalid or oversized Skill ZIP.");
  let end = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--)
    if (
      buffer.readUInt32LE(i) === 0x06054b50 &&
      i + 22 + buffer.readUInt16LE(i + 20) === buffer.length
    ) {
      end = i;
      break;
    }
  if (end < 0 || buffer.readUInt16LE(end + 4) || buffer.readUInt16LE(end + 6))
    throw new Error("Unsupported Skill ZIP.");
  const count = buffer.readUInt16LE(end + 10),
    central = buffer.readUInt32LE(end + 16);
  if (
    count > PACKAGE_MAX_FILES ||
    count === 65535 ||
    central > end ||
    central + buffer.readUInt32LE(end + 12) !== end
  )
    throw new Error("Skill ZIP directory exceeds its limit.");
  let offset = central,
    total = 0;
  const files = new Map<string, Buffer>(),
    paths = new Set<string>();
  for (let i = 0; i < count; i++) {
    if (offset + 46 > end || buffer.readUInt32LE(offset) !== 0x02014b50)
      throw new Error("Invalid Skill ZIP directory.");
    const flags = buffer.readUInt16LE(offset + 8),
      method = buffer.readUInt16LE(offset + 10);
    const crc = buffer.readUInt32LE(offset + 16);
    const compressed = buffer.readUInt32LE(offset + 20),
      size = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28),
      extra = buffer.readUInt16LE(offset + 30),
      comment = buffer.readUInt16LE(offset + 32);
    const local = buffer.readUInt32LE(offset + 42),
      mode = buffer.readUInt32LE(offset + 38) >>> 16;
    if (offset + 46 + nameLength + extra + comment > end)
      throw new Error("Truncated Skill ZIP entry.");
    const name = buffer
      .subarray(offset + 46, offset + 46 + nameLength)
      .toString("utf8");
    offset += 46 + nameLength + extra + comment;
    const path = name.endsWith("/") ? name.slice(0, -1) : name;
    if (
      !safeResourcePath(path) ||
      paths.has(path) ||
      flags & 1 ||
      (mode & 0xf000) === 0xa000
    )
      throw new Error("Unsafe or duplicate Skill ZIP path.");
    paths.add(path);
    if (name.endsWith("/")) continue;
    total += size;
    if (
      size > 8 * 1024 * 1024 ||
      total > PACKAGE_MAX_BYTES ||
      // Data resources such as CSV fixtures compress far beyond text, and the
      // per-entry output cap already bounds decompression.
      size / Math.max(compressed, 1) > 1000
    )
      throw new Error("Skill ZIP exceeds its resource budget.");
    if (local + 30 > central || buffer.readUInt32LE(local) !== 0x04034b50)
      throw new Error("Invalid Skill ZIP entry header.");
    const localNameLength = buffer.readUInt16LE(local + 26),
      localExtra = buffer.readUInt16LE(local + 28);
    if (
      buffer
        .subarray(local + 30, local + 30 + localNameLength)
        .toString("utf8") !== name ||
      buffer.readUInt16LE(local + 8) !== method
    )
      throw new Error("Conflicting Skill ZIP headers.");
    const start = local + 30 + localNameLength + localExtra;
    if (start + compressed > central)
      throw new Error("Truncated Skill ZIP data.");
    const bytes = buffer.subarray(start, start + compressed);
    const value =
      method === 0
        ? bytes
        : method === 8
          ? inflateRawSync(bytes, { maxOutputLength: Math.max(size, 1) })
          : null;
    if (!value || value.length !== size || crc32(value) !== crc)
      throw new Error("Unsupported or damaged Skill ZIP resource.");
    files.set(path, value);
  }
  if (offset !== end) throw new Error("Invalid Skill ZIP directory length.");
  return files;
}
