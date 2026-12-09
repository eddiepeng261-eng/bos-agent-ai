import { workOutputCards, type WorkOutput } from "./work-output-model";
import type { SdkMedia } from "../../shared/sdk-media";
import type { FileResource } from "../../shared/workspace-files";

/**
 * Cards are chosen from the turn's own declarations and SDK rows. No workspace
 * read is involved: the receipt lands after the final reply, so an async gate
 * would render the SDK copy first and swap it once the read resolved.
 */
export function useWorkOutputCards(
  files: WorkOutput[],
  media: readonly SdkMedia[],
  resource?: FileResource | null,
) {
  return workOutputCards(files, media, resource?.cwd ?? "");
}
