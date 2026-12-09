import { MAX_ATTACHMENTS } from "../../shared/attachments.js";
import type { OmpImageInput } from "../file-recognition.js";

export function ompImageInput(images?: OmpImageInput[]): { images?: OmpImageInput[] } {
  if (images === undefined || (Array.isArray(images) && !images.length))
    return {};
  if (
    !Array.isArray(images) ||
    images.length > MAX_ATTACHMENTS ||
    images.some(
      (image) =>
        !image ||
        image.type !== "image" ||
        !["image/png", "image/jpeg", "image/gif", "image/webp"].includes(
          image.mimeType,
        ) ||
        typeof image.data !== "string" ||
        !image.data.length ||
        image.data.length > 6_000_000 ||
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
          image.data,
        ) ||
        Object.keys(image).some(
          (key) => !["type", "data", "mimeType"].includes(key),
        ),
    )
  )
    throw new Error("OMP image input is invalid");
  return { images };
}
