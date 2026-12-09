import { isIP } from "node:net";

/** Deliberately IPv4-only until a complete IPv6 public-range policy is available. */
export function isPublicIpv4(address: string): boolean {
  if (isIP(address) !== 4) return false;
  const [a, b, c] = address.split(".").map(Number);
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 0 || b === 168 || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  );
}

export function isSmallRasterIcon(bytes: Buffer): boolean {
  if (bytes.length < 24 || bytes.length > 128 * 1024) return false;
  if (bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) {
    if (
      bytes.length < 33 ||
      bytes.readUInt32BE(8) !== 13 ||
      bytes.toString("ascii", 12, 16) !== "IHDR"
    )
      return false;
    const width = bytes.readUInt32BE(16),
      height = bytes.readUInt32BE(20);
    return width > 0 && height > 0 && width <= 512 && height <= 512;
  }
  if (bytes.readUInt32LE(0) !== 0x00010000) return false;
  const count = bytes.readUInt16LE(4);
  if (!count || count > 32 || bytes.length < 6 + count * 16) return false;
  for (let i = 0; i < count; i++) {
    const offset = 6 + i * 16;
    const size = bytes.readUInt32LE(offset + 8),
      start = bytes.readUInt32LE(offset + 12);
    if (!size || start < 6 + count * 16 || start + size > bytes.length)
      return false;
    const entry = bytes.subarray(start, start + size);
    // Validate every entry before any native decoder sees the container.
    if (entry.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) {
      if (!isSmallRasterIcon(entry)) return false;
      continue;
    }
    // Only uncompressed 32-bit BITMAPINFOHEADER; older/extended/unknown DIBs fail closed.
    if (entry.length < 40 || entry.readUInt32LE(0) !== 40) return false;
    const width = entry.readInt32LE(4),
      height = entry.readInt32LE(8);
    const directoryWidth = bytes[offset] || 256,
      directoryHeight = bytes[offset + 1] || 256;
    if (
      width !== directoryWidth ||
      height !== directoryHeight * 2 ||
      entry.readUInt16LE(12) !== 1 ||
      entry.readUInt16LE(14) !== 32 ||
      entry.readUInt32LE(16) !== 0 ||
      entry.readUInt32LE(32) !== 0 ||
      entry.length < 40 + width * directoryHeight * 4
    )
      return false;
  }
  return true;
}
