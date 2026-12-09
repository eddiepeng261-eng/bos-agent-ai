import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const GENERATED_IMAGE_TOOL = "generate_image";
const BLOB_PREFIX = "blob:sha256:";
const BLOB_HASH_RE = /^[a-f0-9]{64}$/;
const MAX_GENERATED_IMAGE_BYTES = 35 * 1024 * 1024;
const MAX_GENERATED_IMAGES = 8;
const IMAGE_MIMES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;

export type GeneratedImageMime = (typeof IMAGE_MIMES)[number];
export type GeneratedImageRef = {
  index: number;
  mimeType: GeneratedImageMime;
  bytes: number;
};

type StoredImage = { mimeType: GeneratedImageMime; bytes: number; read: () => Buffer | null };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isMime(value: unknown): value is GeneratedImageMime {
  return typeof value === "string" && IMAGE_MIMES.some((mime) => mime === value);
}

function decodeImage(data: string): Buffer | null {
  if (
    !data ||
    data.length > Math.ceil((MAX_GENERATED_IMAGE_BYTES * 4) / 3) + 2 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(data)
  )
    return null;
  const bytes = Buffer.from(data, "base64");
  if (!bytes.length || bytes.length > MAX_GENERATED_IMAGE_BYTES) return null;
  return bytes;
}

function parseBlobHash(data: string): string | null {
  if (!data.startsWith(BLOB_PREFIX)) return null;
  const hash = data.slice(BLOB_PREFIX.length);
  return BLOB_HASH_RE.test(hash) ? hash : null;
}

function readBlob(
  hash: string,
  blobsDirectories: readonly string[],
): { bytes: number; read: () => Buffer | null } | null {
  for (const directory of blobsDirectories) {
    if (!directory || directory.includes("\0")) continue;
    const path = join(directory, hash);
    try {
      const info = statSync(path);
      if (!info.isFile() || info.size <= 0 || info.size > MAX_GENERATED_IMAGE_BYTES) continue;
      return {
        bytes: info.size,
        read: () => {
          try {
            const bytes = readFileSync(path);
            if (!bytes.length || bytes.length > MAX_GENERATED_IMAGE_BYTES) return null;
            return bytes;
          } catch {
            return null;
          }
        },
      };
    } catch {
      continue;
    }
  }
  return null;
}

/** OMP may wrap generate_image as write → xd://generate_image with details.xdev. */
export function generateImageDetails(message: unknown): Record<string, unknown> | null {
  if (!isRecord(message) || message.role !== "toolResult") return null;
  const details = isRecord(message.details) ? message.details : null;
  if (!details) return null;
  if (message.toolName === GENERATED_IMAGE_TOOL) return details;
  const xdev = isRecord(details.xdev) ? details.xdev : null;
  if (xdev?.tool !== GENERATED_IMAGE_TOOL) return null;
  return isRecord(xdev.inner) ? xdev.inner : details;
}

export function generateImageToolName(message: unknown): string | undefined {
  if (!isRecord(message) || message.role !== "toolResult") return undefined;
  if (message.toolName === GENERATED_IMAGE_TOOL) return GENERATED_IMAGE_TOOL;
  const details = isRecord(message.details) ? message.details : null;
  const xdev = details && isRecord(details.xdev) ? details.xdev : null;
  if (xdev?.tool === GENERATED_IMAGE_TOOL) return GENERATED_IMAGE_TOOL;
  return typeof message.toolName === "string" ? message.toolName : undefined;
}

function storedImages(
  message: unknown,
  blobsDirectories: readonly string[] = [],
): StoredImage[] {
  const details = generateImageDetails(message);
  if (!details || !Array.isArray(details.images)) return [];
  const images: StoredImage[] = [];
  for (const raw of details.images) {
    if (images.length >= MAX_GENERATED_IMAGES) break;
    if (!isRecord(raw) || !isMime(raw.mimeType) || typeof raw.data !== "string") continue;
    const hash = parseBlobHash(raw.data);
    if (hash) {
      const blob = readBlob(hash, blobsDirectories);
      if (!blob) continue;
      images.push({ mimeType: raw.mimeType, bytes: blob.bytes, read: blob.read });
      continue;
    }
    const bytes = decodeImage(raw.data);
    if (!bytes) continue;
    images.push({
      mimeType: raw.mimeType,
      bytes: bytes.length,
      read: () => bytes,
    });
  }
  return images;
}

export { generatedImageDisplayText } from "../../shared/generated-image.js";

/** Identity only. The payload stays in the OMP blob store or session record. */
export function generatedImageRefs(
  message: unknown,
  blobsDirectories: readonly string[] = [],
): GeneratedImageRef[] {
  return storedImages(message, blobsDirectories).map((image, index) => ({
    index,
    mimeType: image.mimeType,
    bytes: image.bytes,
  }));
}

export function readGeneratedImage(
  message: unknown,
  index: number,
  blobsDirectories: readonly string[] = [],
): { mimeType: GeneratedImageMime; bytes: Buffer } | null {
  if (!Number.isInteger(index) || index < 0) return null;
  const image = storedImages(message, blobsDirectories)[index];
  if (!image) return null;
  const bytes = image.read();
  if (!bytes) return null;
  return { mimeType: image.mimeType, bytes };
}
