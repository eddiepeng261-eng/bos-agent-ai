import { createHash } from "node:crypto";
import { extname } from "node:path";
import {
  FILE_MEDIA_LIMIT,
  FILE_TEXT_LIMIT,
  OFFICE_PREVIEW_LIMIT,
  officePreviewFormat,
  type FileContent,
} from "../../shared/workspace-files.js";
import { imageMimeType } from "../../shared/image-type.js";
import { readBounded, FileOperationError } from "./paths.js";
import { officePreviewData, officeTooLarge } from "./office-preview.js";

export function versionOf(bytes: Buffer, stamp: string): string {
  return `${stamp}:${createHash("sha256").update(bytes).digest("hex")}`;
}
export function decodeText(bytes: Buffer) {
  if (bytes.length > FILE_TEXT_LIMIT)
    throw new FileOperationError("limit", "fileWorkbench.errors.textSizeLimit");
  if (bytes.includes(0))
    throw new FileOperationError("invalid", "fileWorkbench.errors.notUtf8");
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new FileOperationError("invalid", "fileWorkbench.errors.notUtf8");
  }
  const bom = bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]));
  const crlf = text.includes("\r\n");
  const eol = crlf
    ? /(?<!\r)\n/.test(text) || /\r(?!\n)/.test(text)
      ? ("mixed" as const)
      : ("crlf" as const)
    : /\r/.test(text)
      ? ("mixed" as const)
      : ("lf" as const);
  return { text, bom, eol };
}
export async function readContent(
  root: string,
  path: string,
): Promise<FileContent> {
  const format = officePreviewFormat(path);
  try {
    const { bytes, stamp } = await readBounded(root, path, format ? OFFICE_PREVIEW_LIMIT : FILE_MEDIA_LIMIT);
    if (format) {
      const preview = await officePreviewData(format, bytes);
      return "reason" in preview
        ? { type: "unavailable", ...preview }
        : { type: "office", ...preview };
    }
    if (bytes.subarray(0, 16).toString() === "SQLite format 3\0")
      return { type: "sqlite" };
    const image = imageMimeType(bytes);
    if (image)
      return { type: "image", data: bytes.toString("base64"), mimeType: image };
    if (bytes.subarray(0, 5).toString() === "%PDF-")
      return {
        type: "pdf",
        data: bytes.toString("base64"),
        mimeType: "application/pdf",
      };
    const media: Record<string, ["audio" | "video", string]> = {
      ".mp3": ["audio", "audio/mpeg"],
      ".wav": ["audio", "audio/wav"],
      ".ogg": ["audio", "audio/ogg"],
      ".m4a": ["audio", "audio/mp4"],
      ".mp4": ["video", "video/mp4"],
      ".webm": ["video", "video/webm"],
    };
    const kind = media[extname(path).toLowerCase()];
    if (kind)
      return {
        type: kind[0],
        mimeType: kind[1],
        data: bytes.toString("base64"),
      };
    return {
      type: "text",
      ...decodeText(bytes),
      version: versionOf(bytes, stamp),
    };
  } catch (error) {
    if (
      error instanceof FileOperationError &&
      (error.code === "limit" || error.code === "invalid")
    )
      return { type: "unavailable", reason: format && error.code === "limit" ? officeTooLarge : error.message };
    throw error;
  }
}
