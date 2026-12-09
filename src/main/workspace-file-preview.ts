import { open, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";
import {
  isDeniedReviewPath,
  PROJECT_FILE_BINARY_PREVIEW_LIMIT,
  PROJECT_FILE_PREVIEW_LIMIT,
  projectFilePreviewSchema,
} from "../shared/review.js";
import type { ProjectFilePreview } from "../shared/review.js";
import { imageMimeType } from "../shared/image-type.js";
import { isPdf } from "./attachment-store.js";
import { resolveUnderCwd } from "../infrastructure/review-fs.js";

/** Read a bounded text, image, or PDF preview from an authorized workspace root. */
export async function readWorkspaceFilePreview(
  cwd: string,
  path: string,
): Promise<ProjectFilePreview> {
  const absolute = resolveUnderCwd(cwd, path);
  if (!absolute || isDeniedReviewPath(path))
    throw new Error("文件路径无效或不允许预览。");
  const root = await realpath(cwd);
  const canonical = await realpath(absolute).catch(() => null);
  if (!canonical) throw new Error("文件路径无效或文件已不存在。");
  const canonicalRelative = relative(root, canonical);
  if (
    !canonicalRelative ||
    canonicalRelative === ".." ||
    canonicalRelative.startsWith(`..${sep}`) ||
    isAbsolute(canonicalRelative) ||
    isDeniedReviewPath(canonicalRelative)
  )
    throw new Error("文件路径无效或不允许预览。");
  if (!(await stat(canonical).catch(() => null))?.isFile())
    throw new Error("该路径不是文件，或文件已不存在。");

  const handle = await open(canonical, "r");
  try {
    const buffer = Buffer.alloc(PROJECT_FILE_BINARY_PREVIEW_LIMIT + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const bytes = buffer.subarray(0, bytesRead);
    const imageType = imageMimeType(bytes);
    const pdf = isPdf(bytes);
    if (imageType || pdf) {
      if (bytesRead > PROJECT_FILE_BINARY_PREVIEW_LIMIT)
        return projectFilePreviewSchema.parse({
          type: "unavailable",
          path,
          reason: "文件过大，无法在侧栏预览。",
        });
      return projectFilePreviewSchema.parse({
        type: pdf ? "pdf" : "image",
        path,
        mimeType: pdf ? "application/pdf" : imageType,
        data: bytes.toString("base64"),
      });
    }

    const textBytes = bytes.subarray(0, Math.min(bytesRead, PROJECT_FILE_PREVIEW_LIMIT));
    const truncated = bytesRead > PROJECT_FILE_PREVIEW_LIMIT;
    if (textBytes.includes(0))
      return projectFilePreviewSchema.parse({
        type: "unavailable",
        path,
        reason: "此文件格式暂不支持内置预览。",
      });
    let text: string | undefined;
    const maxTrim = truncated ? Math.min(3, textBytes.length) : 0;
    for (let trim = 0; trim <= maxTrim; trim += 1) {
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(
          textBytes.subarray(0, textBytes.length - trim),
        );
        break;
      } catch {
        // A truncated preview can end in the middle of one UTF-8 character.
      }
    }
    if (text === undefined)
      return projectFilePreviewSchema.parse({
        type: "unavailable",
        path,
        reason: "此文件格式暂不支持内置预览。",
      });
    return projectFilePreviewSchema.parse({ type: "text", path, text, truncated });
  } finally {
    await handle.close();
  }
}
