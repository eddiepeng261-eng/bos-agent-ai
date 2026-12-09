import { open, unlink } from "node:fs/promises";
import { join } from "node:path";
import {
  generatedImageFileExtension,
  generatedImageSuggestedBasename,
  type GeneratedImagePreview,
} from "../../shared/generated-image.js";

export async function downloadGeneratedImageToDesktop(
  desktop: string,
  image: {
    suggestedName: string;
    mimeType: GeneratedImagePreview["mimeType"];
    bytes: Uint8Array;
  },
): Promise<void> {
  let stem =
    generatedImageSuggestedBasename(
      { subject: image.suggestedName },
      0,
    ).replace(/^\.+/, "") || "generated-image";
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(stem))
    stem = `image-${stem}`;
  // Leave room for collision suffixes on filesystems with a 255-byte name limit.
  let name = "";
  for (const character of stem) {
    if (Buffer.byteLength(name + character) > 200) break;
    name += character;
  }
  const extension = generatedImageFileExtension(image.mimeType);
  for (let index = 0; index < 1000; index++) {
    const suffix = index ? ` (${index})` : "";
    const destination = join(desktop, `${name}${suffix}.${extension}`);
    let file;
    try {
      file = await open(destination, "wx");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw error;
    }
    try {
      await file.writeFile(image.bytes);
      await file.close();
    } catch (error) {
      await file.close().catch(() => {});
      await unlink(destination).catch(() => {});
      throw error;
    }
    return;
  }
  throw new Error("桌面上的同名图片过多，请整理后重试。");
}
