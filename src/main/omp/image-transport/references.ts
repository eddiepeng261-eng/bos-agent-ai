/**
 * Reference images an OpenAI-compatible image edit request carries.
 *
 * OMP posts `image` (one reference) or `input_references` (one or more) as
 * `data:` URLs; the gateway turns them back into bytes so every adapter can
 * choose its own edit protocol instead of forwarding an OpenAI-shaped body.
 */
export type ReferenceImage = { bytes: Uint8Array; mimeType: string };

const DATA_URL = /^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=\s]+)$/iu;
const MAX_REFERENCE_BYTES = 20 * 1024 * 1024;
const MAX_REFERENCE_COUNT = 8;

const DATA_URL_MESSAGE = "Reference images must be sent as base64 data URLs";

function dataUrl(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  const nested = row.image_url ?? row.image;
  if (nested && typeof nested === "object" && !Array.isArray(nested))
    return typeof (nested as Record<string, unknown>).url === "string"
      ? ((nested as Record<string, unknown>).url as string)
      : undefined;
  if (typeof nested === "string") return nested;
  return typeof row.url === "string" ? row.url : undefined;
}

/** Decode the reference images of one edit request, or explain why they are unusable. */
export function referenceImages(
  body: { image?: unknown; input_references?: unknown },
): { images: ReferenceImage[] } | { error: string } {
  const raw = body.input_references ?? body.image;
  if (raw === undefined || raw === null) return { images: [] };
  const list = Array.isArray(raw) ? raw : [raw];
  if (list.length > MAX_REFERENCE_COUNT)
    return { error: `At most ${MAX_REFERENCE_COUNT} reference images are supported` };
  const images: ReferenceImage[] = [];
  for (const item of list) {
    const url = dataUrl(item)?.trim();
    if (!url) return { error: DATA_URL_MESSAGE };
    const match = DATA_URL.exec(url);
    if (!match) return { error: DATA_URL_MESSAGE };
    const bytes = Buffer.from(match[2]!.replace(/\s+/gu, ""), "base64");
    if (!bytes.length) return { error: DATA_URL_MESSAGE };
    if (bytes.length > MAX_REFERENCE_BYTES) return { error: "A reference image is too large" };
    images.push({ bytes, mimeType: match[1]!.toLowerCase() });
  }
  return { images };
}
