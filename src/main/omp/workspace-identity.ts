import { stat } from "node:fs/promises";
import { z } from "zod";

export const workspaceIdentitySchema = z
  .object({
    dev: z.string(),
    ino: z.string(),
    birthtimeNs: z.string(),
  })
  .strict();
export type WorkspaceIdentity = z.infer<typeof workspaceIdentitySchema>;

export async function readWorkspaceIdentity(
  cwd: string,
): Promise<WorkspaceIdentity | undefined> {
  try {
    const info = await stat(cwd, { bigint: true });
    if (!info.isDirectory() || info.ino === 0n) return undefined;
    return {
      dev: String(info.dev),
      ino: String(info.ino),
      birthtimeNs: String(info.birthtimeNs),
    };
  } catch (error) {
    if (
      ["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(
        (error as NodeJS.ErrnoException).code ?? "",
      )
    )
      return undefined;
    throw error;
  }
}
