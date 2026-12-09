import { z } from "zod";

/** Folder repair changes host bindings, never the directory on disk. */
export const projectFolderCommandSchemas = [
  z
    .object({
      action: z.literal("editProjectSources"),
      projectId: z.string().min(1).max(64).nullable(),
      previousCwd: z.string().min(1).max(4096).nullable(),
      name: z.string().trim().min(1).max(120),
      folders: z.array(z.string().min(1).max(4096)).max(32),
      primaryCwd: z.string().min(1).max(4096).nullable(),
      expectedFolders: z.array(z.string().min(1).max(4096)).max(32).optional(),
      expectedName: z.string().min(1).max(120).optional(),
      folderConfirmations: z.array(z.string().uuid()).max(32).optional(),
    })
    .strict(),
  // cwd 为 null 表示解除项目绑定，已有会话保留各自的工作目录。
  z
    .object({
      action: z.literal("bindProjectFolder"),
      projectId: z.string().min(1).max(64),
      cwd: z.string().min(1).max(4096).nullable(),
    })
    .strict(),
  z
    .object({
      action: z.literal("replaceProjectFolder"),
      previousCwd: z.string().min(1).max(4096),
      cwd: z.string().min(1).max(4096),
    })
    .strict(),
] as const;
