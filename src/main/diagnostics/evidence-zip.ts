import { crc32 as zlibCrc32, deflateRawSync, inflateRawSync } from 'node:zlib';
import {
  EVIDENCE_MAX_ENTRIES,
  EVIDENCE_MAX_UNPACK_BYTES,
  EvidenceError,
} from '../../shared/diagnostics-evidence';

export interface ZipEntry {
  readonly path: string;
  readonly data: Buffer;
}

// Fallback CRC-32 table in case zlib.crc32 is missing in an unusual runtime
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

export function computeCrc32(buf: Uint8Array): number {
  if (typeof zlibCrc32 === 'function') {
    return zlibCrc32(buf) >>> 0;
  }
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function normalizeZipPath(rawPath: string): string {
  if (typeof rawPath !== 'string' || rawPath.length === 0 || rawPath.length > 1024) {
    throw new EvidenceError('path_traversal', 'Invalid path length');
  }
  // Reject absolute paths, Windows drive letters, null bytes, backslashes
  if (rawPath.startsWith('/') || rawPath.startsWith('\\') || /^[a-zA-Z]:/.test(rawPath) || rawPath.includes('\0')) {
    throw new EvidenceError('path_traversal', `Absolute path or drive letter: ${rawPath}`);
  }
  const parts = rawPath.replace(/\\/g, '/').split('/');
  const normalized: string[] = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      throw new EvidenceError('path_traversal', `Path traversal with '..': ${rawPath}`);
    }
    normalized.push(part);
  }
  if (normalized.length === 0) {
    throw new EvidenceError('path_traversal', 'Path resolves to empty');
  }
  return normalized.join('/');
}

/**
 * Creates a standard ZIP archive buffer compatible with system unzip.
 */
export function createZipArchive(entries: readonly ZipEntry[]): Buffer {
  if (entries.length > EVIDENCE_MAX_ENTRIES) {
    throw new EvidenceError('unpack_budget_exceeded', `Too many entries: ${entries.length}`);
  }

  const seenPaths = new Set<string>();
  const localHeaders: Buffer[] = [];
  const centralHeaders: Buffer[] = [];
  let currentOffset = 0;

  // Fixed DOS date/time: 2026-01-01 00:00:00 (DOSTIME = 0, DOSDATE = ((2026-1980)<<9) | (1<<5) | 1)
  const dosTime = 0;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;

  for (const entry of entries) {
    const normPath = normalizeZipPath(entry.path);
    if (seenPaths.has(normPath)) {
      throw new EvidenceError('duplicate_path', `Duplicate entry path: ${normPath}`);
    }
    seenPaths.add(normPath);

    const pathBuffer = Buffer.from(normPath, 'utf8');
    const uncompressedData = entry.data;
    const uncompressedSize = uncompressedData.length;
    const crc = computeCrc32(uncompressedData);

    let compressedData: Buffer;
    let method: number;
    if (uncompressedSize === 0) {
      compressedData = Buffer.alloc(0);
      method = 0; // Store
    } else {
      const deflated = deflateRawSync(uncompressedData, { level: 6 });
      // If deflating exceeds 100x compression on > 1MB, store uncompressed to avoid triggering zip bomb defenses on unpack
      const isExtremeRatio = uncompressedSize > 1024 * 1024 && uncompressedSize / deflated.length > 100;
      if (deflated.length < uncompressedSize && !isExtremeRatio) {
        compressedData = deflated;
        method = 8; // Deflate
      } else {
        compressedData = uncompressedData;
        method = 0; // Store
      }
    }
    const compressedSize = compressedData.length;

    // Local file header (30 bytes + filename)
    const localHeader = Buffer.alloc(30 + pathBuffer.length);
    localHeader.writeUInt32LE(0x04034b50, 0); // signature
    localHeader.writeUInt16LE(20, 4); // version needed (2.0)
    localHeader.writeUInt16LE(0x0800, 6); // general purpose bit flag (UTF-8)
    localHeader.writeUInt16LE(method, 8); // compression method
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressedSize, 18);
    localHeader.writeUInt32LE(uncompressedSize, 22);
    localHeader.writeUInt16LE(pathBuffer.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra field length
    pathBuffer.copy(localHeader, 30);

    localHeaders.push(localHeader, compressedData);

    // Central directory header (46 bytes + filename)
    const centralHeader = Buffer.alloc(46 + pathBuffer.length);
    centralHeader.writeUInt32LE(0x02014b50, 0); // signature
    centralHeader.writeUInt16LE(0x0314, 4); // version made by: Unix 2.0
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressedSize, 20);
    centralHeader.writeUInt32LE(uncompressedSize, 24);
    centralHeader.writeUInt16LE(pathBuffer.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra field length
    centralHeader.writeUInt16LE(0, 32); // comment length
    centralHeader.writeUInt16LE(0, 34); // disk number start
    centralHeader.writeUInt16LE(0, 36); // internal file attributes
    centralHeader.writeUInt32LE((0o100600 << 16) >>> 0, 38); // unsigned Unix regular file, owner-only evidence
    centralHeader.writeUInt32LE(currentOffset, 42); // relative offset of local header
    pathBuffer.copy(centralHeader, 46);

    centralHeaders.push(centralHeader);

    currentOffset += localHeader.length + compressedData.length;
  }

  const centralDirOffset = currentOffset;
  const centralDirSize = centralHeaders.reduce((sum, h) => sum + h.length, 0);

  // End of Central Directory record (22 bytes)
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // signature
  eocd.writeUInt16LE(0, 4); // disk number
  eocd.writeUInt16LE(0, 6); // start disk
  eocd.writeUInt16LE(entries.length, 8); // entries on this disk
  eocd.writeUInt16LE(entries.length, 10); // total entries
  eocd.writeUInt32LE(centralDirSize, 12);
  eocd.writeUInt32LE(centralDirOffset, 16);
  eocd.writeUInt16LE(0, 20); // comment length

  return Buffer.concat([...localHeaders, ...centralHeaders, eocd]);
}

/**
 * Reads and unpacks a standard ZIP archive buffer with strict security defenses:
 * - 32 MiB unpack budget with decompression maxOutputLength limit
 * - Cross-check between local header and central directory
 * - Path traversal defense
 * - Duplicate path defense
 * - Symlink defense
 * - Zip bomb defense
 * - CRC-32 verification
 */
export function readZipArchive(buffer: Buffer): ZipEntry[] {
  if (buffer.length < 22) {
    throw new EvidenceError('corrupt_zip', 'Buffer too small for ZIP');
  }

  // Locate End of Central Directory (EOCD) by scanning backwards from end of buffer
  let eocdOffset = -1;
  const maxSearch = Math.min(buffer.length, 65536 + 22);
  for (let i = buffer.length - 22; i >= buffer.length - maxSearch; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new EvidenceError('corrupt_zip', 'End of central directory not found');
  }

  const diskNumber = buffer.readUInt16LE(eocdOffset + 4);
  const startDisk = buffer.readUInt16LE(eocdOffset + 6);
  if (diskNumber !== 0 || startDisk !== 0) {
    throw new EvidenceError('unsupported_version', 'Multi-disk split ZIP archives are not supported');
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const centralDirSize = buffer.readUInt32LE(eocdOffset + 12);
  const centralDirOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (totalEntries > EVIDENCE_MAX_ENTRIES) {
    throw new EvidenceError('unpack_budget_exceeded', `Entries count ${totalEntries} exceeds limit`);
  }
  if (centralDirOffset + centralDirSize > buffer.length) {
    throw new EvidenceError('corrupt_zip', 'Central directory points beyond buffer bounds');
  }

  const entries: ZipEntry[] = [];
  const seenPaths = new Set<string>();
  let totalUnpackedBytes = 0;
  let cdPtr = centralDirOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (cdPtr + 46 > centralDirOffset + centralDirSize) {
      throw new EvidenceError('corrupt_zip', 'Unexpected end of central directory');
    }
    const signature = buffer.readUInt32LE(cdPtr);
    if (signature !== 0x02014b50) {
      throw new EvidenceError('corrupt_zip', `Invalid central header signature: 0x${signature.toString(16)}`);
    }

    const versionNeeded = buffer.readUInt16LE(cdPtr + 6);
    if (versionNeeded > 20) {
      throw new EvidenceError('unsupported_version', `ZIP version needed ${versionNeeded} is unsupported (max 20)`);
    }

    const flags = buffer.readUInt16LE(cdPtr + 8);
    // Bit 0: encrypted
    if (flags & 0x0001) {
      throw new EvidenceError('unsupported_version', 'Encrypted zip entries are not supported');
    }

    const method = buffer.readUInt16LE(cdPtr + 10);
    if (method !== 0 && method !== 8) {
      throw new EvidenceError('unsupported_version', `Unsupported compression method ${method}`);
    }

    const crc = buffer.readUInt32LE(cdPtr + 16);
    const compressedSize = buffer.readUInt32LE(cdPtr + 20);
    const uncompressedSize = buffer.readUInt32LE(cdPtr + 24);
    const filenameLen = buffer.readUInt16LE(cdPtr + 28);
    const extraLen = buffer.readUInt16LE(cdPtr + 30);
    const commentLen = buffer.readUInt16LE(cdPtr + 32);
    const externalAttr = buffer.readUInt32LE(cdPtr + 38);
    const localHeaderOffset = buffer.readUInt32LE(cdPtr + 42);

    // Symlink defense: check Unix file type bits in external attribute (0o120000 = symlink)
    const unixMode = (externalAttr >>> 16) & 0xffff;
    if ((unixMode & 0o170000) === 0o120000) {
      throw new EvidenceError('symlink_not_allowed', 'ZIP archive contains symlink entry');
    }

    // Path extraction and validation
    const rawPath = buffer.subarray(cdPtr + 46, cdPtr + 46 + filenameLen).toString('utf8');
    const normPath = normalizeZipPath(rawPath);

    if (seenPaths.has(normPath)) {
      throw new EvidenceError('duplicate_path', `Duplicate entry path: ${normPath}`);
    }
    seenPaths.add(normPath);

    // Budget defense on declared size
    if (totalUnpackedBytes + uncompressedSize > EVIDENCE_MAX_UNPACK_BYTES) {
      throw new EvidenceError('unpack_budget_exceeded', `Total unpacked size exceeds 32 MiB budget`);
    }

    // Zip bomb defense on compression ratio
    if (uncompressedSize > 1024 * 1024 && compressedSize > 0 && uncompressedSize / compressedSize > 100) {
      throw new EvidenceError('zip_bomb', `Suspicious compression ratio on ${normPath}`);
    }

    // Read and cross-verify local file header
    if (localHeaderOffset + 30 > buffer.length) {
      throw new EvidenceError('corrupt_zip', 'Local header offset out of bounds');
    }
    const localSig = buffer.readUInt32LE(localHeaderOffset);
    if (localSig !== 0x04034b50) {
      throw new EvidenceError('corrupt_zip', 'Invalid local file header signature');
    }

    const localFlags = buffer.readUInt16LE(localHeaderOffset + 6);
    if (localFlags & 0x0001) {
      throw new EvidenceError('unsupported_version', 'Encrypted local entry is not supported');
    }
    const localMethod = buffer.readUInt16LE(localHeaderOffset + 8);
    if (localMethod !== method) {
      throw new EvidenceError('corrupt_zip', `Method mismatch between central (${method}) and local (${localMethod})`);
    }

    // If data descriptor flag (bit 3) is not set, cross-check sizes and CRC
    if ((localFlags & 0x0008) === 0) {
      const localCrc = buffer.readUInt32LE(localHeaderOffset + 14);
      const localComp = buffer.readUInt32LE(localHeaderOffset + 18);
      const localUncomp = buffer.readUInt32LE(localHeaderOffset + 22);
      if (localCrc !== crc || localComp !== compressedSize || localUncomp !== uncompressedSize) {
        throw new EvidenceError('corrupt_zip', `Header field mismatch between local and central for ${normPath}`);
      }
    }

    const localFilenameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const localFilename = buffer.subarray(localHeaderOffset + 30, localHeaderOffset + 30 + localFilenameLen).toString('utf8');
    if (localFilename !== rawPath) {
      throw new EvidenceError('corrupt_zip', `Filename mismatch between local (${localFilename}) and central (${rawPath})`);
    }

    const dataOffset = localHeaderOffset + 30 + localFilenameLen + localExtraLen;
    if (dataOffset + compressedSize > buffer.length) {
      throw new EvidenceError('corrupt_zip', 'Compressed data extends beyond buffer bounds');
    }

    const compressedSlice = buffer.subarray(dataOffset, dataOffset + compressedSize);
    let unpackedData: Buffer;

    const remainingBudget = EVIDENCE_MAX_UNPACK_BYTES - totalUnpackedBytes;

    if (method === 0) {
      if (compressedSize !== uncompressedSize) {
        throw new EvidenceError('corrupt_zip', 'Stored entry size mismatch');
      }
      unpackedData = Buffer.from(compressedSlice);
    } else {
      // Deflate with strictly bounded maxOutputLength:
      // Prevents decompression of malicious zip bomb from allocating beyond the declared size or remaining budget
      const maxAllowedDecompress = Math.min(uncompressedSize, remainingBudget);
      try {
        unpackedData = inflateRawSync(compressedSlice, { maxOutputLength: maxAllowedDecompress });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('output') || msg.includes('buffer') || msg.includes('length')) {
          throw new EvidenceError('unpack_budget_exceeded', `Decompression exceeded budget for ${normPath}`);
        }
        throw new EvidenceError('corrupt_zip', `Deflate decompression failed: ${msg}`);
      }
    }

    if (unpackedData.length !== uncompressedSize) {
      throw new EvidenceError('corrupt_zip', `Unpacked size ${unpackedData.length} does not match header ${uncompressedSize}`);
    }

    totalUnpackedBytes += unpackedData.length;
    if (totalUnpackedBytes > EVIDENCE_MAX_UNPACK_BYTES) {
      throw new EvidenceError('unpack_budget_exceeded', `Cumulative unpacked bytes exceeded 32 MiB budget`);
    }

    const actualCrc = computeCrc32(unpackedData);
    if (actualCrc !== crc) {
      throw new EvidenceError('checksum_mismatch', `CRC-32 mismatch for ${normPath}`);
    }

    entries.push({ path: normPath, data: unpackedData });

    cdPtr += 46 + filenameLen + extraLen + commentLen;
  }

  return entries;
}
