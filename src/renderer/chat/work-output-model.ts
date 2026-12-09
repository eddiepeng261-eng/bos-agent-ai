import { z } from "zod";
import { isHtmlPreview } from "../../shared/html-preview";
import type { ToolCardView } from "../../shared/agent";
import {
  generatedImageSourceSchema,
  type GeneratedImageIdentity,
} from "../../shared/generated-image";
import { workspaceRelativeFilePath } from "../../shared/review";
import type { SdkMedia } from "../../shared/sdk-media";
import { FILE_MEDIA_LIMIT } from "../../shared/workspace-files";
import {
  MAX_ATTACHMENTS,
  MAX_ATTACHMENT_BYTES,
} from "../../shared/attachments";

const registeredFile = z.object({
  path: z.string().min(1).max(4096),
  name: z.string().min(1).max(240),
  size: z.number().int().min(1).max(MAX_ATTACHMENT_BYTES),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  generatedImage: generatedImageSourceSchema.optional(),
});
const declaration = z.object({
  bosagent_resource_delivery: z.object({
    version: z.literal(1),
    previewPath: z.string().min(1).max(4096).optional(),
    files: z.array(registeredFile).min(1).max(MAX_ATTACHMENTS),
  }),
});
export type WorkOutput = Readonly<z.infer<typeof registeredFile>>;

/** Media a Work card can preview in place. Others need the SDK card to play. */
const INLINE_MEDIA = /\.(mp4|webm|mp3|wav|ogg|m4a)$/i;

/** Registration is evidence of an intended result, never of SDK sync success. */
export function deliveredResults(
  tools: readonly ToolCardView[],
  cwd: string,
  images: readonly GeneratedImageIdentity[],
): WorkOutput[] {
  const files = new Map<string, WorkOutput>();
  const existing = new Set(
    images.map((image) => `${image.entryId}:${image.index}`),
  );
  for (const tool of tools) {
    if (tool.name !== "deliver_resources" || tool.status !== "done") continue;
    try {
      const parsed = declaration.safeParse(JSON.parse(tool.output));
      if (!parsed.success) continue;
      for (const file of parsed.data.bosagent_resource_delivery.files) {
        const path = workspaceRelativeFilePath(file.path, cwd);
        if (!path || path.split("/").at(-1) !== file.name) continue;
        if (
          file.generatedImage &&
          existing.has(
            `${file.generatedImage.entryId}:${file.generatedImage.index}`,
          )
        )
          continue;
        const identity = `${path}:${file.sha256}`;
        if (files.has(identity) || files.size < MAX_ATTACHMENTS)
          files.set(identity, { ...file, path });
      }
    } catch {
      /* Malformed historical tool output is not a result declaration. */
    }
  }
  return [...files.values()];
}

export function requestedHtmlPreview(tools: readonly ToolCardView[], cwd: string) {
  for (const tool of [...tools].reverse()) {
    if (tool.name !== "deliver_resources" || tool.status !== "done") continue;
    try {
      const parsed = declaration.safeParse(JSON.parse(tool.output));
      const delivery = parsed.success ? parsed.data.bosagent_resource_delivery : null;
      if (delivery?.previewPath && delivery.files.some((file) => file.path === delivery.previewPath && !file.generatedImage)) {
        const path = workspaceRelativeFilePath(delivery.previewPath, cwd);
        if (path && isHtmlPreview(path)) return path;
      }
    } catch {
      /* Ignore malformed historical output. */
    }
  }
  return null;
}

/** Missing/unconfirmed identity deliberately retains the local result. Video
 * rows carry no SDK size, so a frozen hash alone must identify their bytes. */
export function undeliveredResults(files: readonly WorkOutput[], media: readonly SdkMedia[], cwd: string): WorkOutput[] {
  return files.filter(file => !media.some(item => item.deliveredFile && (item.size === undefined || item.size === file.size) &&
    item.deliveredFile.sha256 === file.sha256 && workspaceRelativeFilePath(item.deliveredFile.path, cwd) === file.path));
}

/**
 * One delivered result owns one card, from the declaration onward. The receipt
 * that carries `deliveredFile` is written only after the final reply, so waiting
 * for it paints the SDK copy first and swaps it later; the declaration is the
 * authority instead. Images keep their SDK card because only it can save the
 * original bytes, and media a Work card cannot preview keeps the SDK card so the
 * bytes stay playable.
 */
export function workOutputCards(
  files: readonly WorkOutput[],
  media: readonly SdkMedia[],
  cwd: string,
) {
  const owner = new Map<WorkOutput, SdkMedia>();
  const owned = new Set<SdkMedia>();
  const suppressed = new Set<WorkOutput>();
  for (const item of media) {
    // A pending receipt only has a name/size, and videos may have neither. Match
    // within this turn's declarations so the card does not change mid-turn.
    const size = (file: WorkOutput) => item.size === undefined || item.size === file.size;
    const frozen = item.deliveredFile;
    const path = frozen ? workspaceRelativeFilePath(frozen.path, cwd) : null;
    // The declaration owns the card even when the frozen bytes drifted from the
    // current file: `deliveredCopies` keeps the delivered copy reachable, so a
    // second SDK card would only repeat the same result.
    const declared = frozen
      ? files.filter((file) => file.path === path && size(file))
      : files.filter((file) => item.name !== "" && file.name === item.name && size(file));
    // A video row carries neither name nor size, so its declaration is the one
    // previewable video this turn produced.
    const match = frozen || item.name !== "" ? (declared.length === 1 ? declared[0] : undefined)
      : item.type === 4
        ? files.filter((file) => INLINE_MEDIA.test(file.path) && size(file)).length === 1
          ? files.find((file) => INLINE_MEDIA.test(file.path) && size(file))
          : undefined
        : undefined;
    if (!match) continue;
    // Only the SDK card can save an original image.
    if (item.type === 1) continue;
    // Media beyond the inline preview limit would leave no playable card.
    if (INLINE_MEDIA.test(match.path) && match.size > FILE_MEDIA_LIMIT) {
      suppressed.add(match);
      continue;
    }
    owner.set(match, item);
    owned.add(item);
  }
  return {
    outputs: files.filter((file) => !suppressed.has(file)),
    deliveredCopies: owner,
    media: media.filter((item) => !owned.has(item)),
  };
}
