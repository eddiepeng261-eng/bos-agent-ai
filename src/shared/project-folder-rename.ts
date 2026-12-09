import { z } from "zod";

export const projectFolderRenameParams = z
  .object({
    name: z
      .string()
      .min(1)
      .max(200)
      .refine(
        (value) =>
          value.trim() === value &&
          !/[<>:"/\\|?*\x00-\x1f]/.test(value) &&
          !/[. ]$/.test(value) &&
          ![".", ".."].includes(value) &&
          !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value),
        "Use one folder name without a path",
      ),
    expectedCwd: z.string().min(1).max(4096),
  })
  .strict();
export type ProjectFolderRenameParams = z.infer<
  typeof projectFolderRenameParams
>;
