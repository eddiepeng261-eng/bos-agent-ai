import { z } from "zod";

export const skillModeSchema = z.enum(["copy", "reference"]);
const id = z.string().regex(/^[a-z0-9][a-z0-9-]{0,159}$/);
const sessionId = z.string().uuid().optional();
export const skillEntrySchema = z
  .object({
    id,
    name: z.string().min(1).max(200),
    description: z.string().max(4000),
    category: z.string().max(100),
    source: z.string().max(2000),
    origin: z.string().max(4096),
    included: z.array(z.string().max(200)).max(64),
    enabled: z.boolean(),
    mode: skillModeSchema,
    scope: z.enum(["global", "project"]),
    projectPath: z.string().nullable(),
    location: z.string().max(4096),
    updatedAt: z.string(),
    availability: z.enum(["ready", "missing", "invalid"]),
  })
  .strict();
export const skillCatalogItemSchema = skillEntrySchema.omit({
  origin: true,
  enabled: true,
  mode: true,
  scope: true,
  projectPath: true,
  location: true,
  availability: true,
});
export const skillSnapshotSchema = z
  .object({ revision: z.string(), entries: z.array(skillEntrySchema) })
  .strict();
export const skillCatalogSchema = z
  .object({
    items: z.array(skillCatalogItemSchema),
    total: z.number().int().nonnegative(),
    page: z.number().int().positive(),
    pageSize: z.number().int().positive(),
  })
  .strict();
export const skillCandidateSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string(),
    description: z.string(),
    path: z.string(),
    source: z.string(),
  })
  .strict();
export const skillScanSchema = z
  .object({
    candidates: z.array(skillCandidateSchema),
    warnings: z.array(z.string()),
  })
  .strict();
export const skillCommandSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list") }).strict(),
  z.object({ action: z.literal("detail"), id }).strict(),
  z
    .object({
      action: z.literal("browse"),
      scene: z.string().max(100).nullable(),
      page: z.number().int().min(1).max(1000),
    })
    .strict(),
  z
    .object({
      action: z.literal("scan"),
      sessionId,
      chooseFolder: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("import"),
      candidateId: z.string().uuid(),
      mode: skillModeSchema,
      scope: z.enum(["global", "project"]),
      sessionId,
      revision: z.string(),
      operationId: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      action: z.literal("install"),
      slug: id,
      revision: z.string(),
      scope: z.enum(["global", "project"]),
      sessionId,
      operationId: z.string().uuid(),
    })
    .strict(),
  z
    .object({ action: z.literal("cancel"), operationId: z.string().uuid() })
    .strict(),
  z
    .object({
      action: z.literal("setEnabled"),
      id,
      enabled: z.boolean(),
      revision: z.string(),
    })
    .strict(),
  z.object({ action: z.literal("remove"), id, revision: z.string() }).strict(),
  z.object({ action: z.literal("reveal"), id }).strict(),
]);
export const skillResultSchema = z
  .object({
    detail: z
      .object({
        markdown: z
          .string()
          .max(256 * 1024)
          .nullable(),
      })
      .strict()
      .optional(),
    snapshot: skillSnapshotSchema.optional(),
    catalog: skillCatalogSchema.optional(),
    scan: skillScanSchema.optional(),
  })
  .strict();

export interface SkillEntryView {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly category: string;
  readonly source: string;
  readonly origin: string;
  readonly included: readonly string[];
  readonly enabled: boolean;
  readonly mode: "copy" | "reference";
  readonly scope: "global" | "project";
  readonly projectPath: string | null;
  readonly location: string;
  readonly updatedAt: string;
  readonly availability: "ready" | "missing" | "invalid";
}
export interface SkillSnapshotView {
  readonly revision: string;
  readonly entries: readonly SkillEntryView[];
}
export interface SkillCatalogItemView {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly category: string;
  readonly source: string;
  readonly included: readonly string[];
  readonly updatedAt: string;
}
export interface SkillCatalogView {
  readonly items: readonly SkillCatalogItemView[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}
export interface SkillCandidateView {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly path: string;
  readonly source: string;
}
export interface SkillScanView {
  readonly candidates: readonly SkillCandidateView[];
  readonly warnings: readonly string[];
}
export interface SkillResult {
  readonly detail?: { readonly markdown: string | null };
  readonly snapshot?: SkillSnapshotView;
  readonly catalog?: SkillCatalogView;
  readonly scan?: SkillScanView;
}
export type SkillCommand = z.infer<typeof skillCommandSchema>;

export const skillInstallParamsSchema = z
  .object({
    source: z.enum(["skillhub", "local"]),
    target: z.string().trim().min(1).max(4096),
    mode: skillModeSchema,
    scope: z.enum(["global", "project"]),
  })
  .strict();
export const skillSearchParamsSchema = z
  .object({
    query: z.string().max(200),
    page: z.number().int().min(1).max(1000).default(1),
  })
  .strict();
export type SkillInstallParams = z.infer<typeof skillInstallParamsSchema>;
export type SkillSearchParams = z.infer<typeof skillSearchParamsSchema>;
export const skillInstallParameters = z.toJSONSchema(skillInstallParamsSchema);
export const skillSearchParameters = z.toJSONSchema(skillSearchParamsSchema);

export interface SkillRuntime {
  revision: string;
  overlayPath: string;
  readPaths: string[];
}
