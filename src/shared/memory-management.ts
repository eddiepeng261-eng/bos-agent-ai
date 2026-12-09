import { z } from "zod";
import { scheduledProjectRefSchema } from "./scheduled-model";

export const memoryResourceSchema = z
  .object({
    identity: z.string().min(1).max(200),
    project: z.string().max(4096).nullable(),
    projectRef: scheduledProjectRefSchema.readonly().nullable(),
  })
  .strict()
  .readonly();
export type MemoryResource = z.infer<typeof memoryResourceSchema>;
export const PROJECT_MEMORY_PAGE_SIZE = 20;
export const MEMORY_CONDITION_LIMIT = 120;
export const memoryOffsetSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const entrySchema = z
  .object({
    id: z.string().min(1).max(200),
    content: z.string(),
    condition: z.string(),
    status: z.enum(["active", "candidate", "disabled", "retired"]),
    source: z.string(),
    evidence: z.array(z.string()).readonly(),
    updated: z.number(),
  })
  .strict()
  .readonly();
export const memorySnapshotSchema = z
  .object({
    revision: z.string(),
    enabled: z.boolean(),
    backend: z.string(),
    entries: z.array(entrySchema).readonly(),
    page: z.object({ offset: memoryOffsetSchema, total: memoryOffsetSchema }).strict().readonly().optional(),
  })
  .strict()
  .readonly();
export type MemorySnapshot = z.infer<typeof memorySnapshotSchema>;
export type MemoryEntry = z.infer<typeof entrySchema>;
export const memoryChangeSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("edit"),
      id: z.string().min(1).max(200),
      content: z.string().trim().min(2).max(2000),
      condition: z.string().trim().max(MEMORY_CONDITION_LIMIT).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("toggle"),
      id: z.string().min(1).max(200),
      enabled: z.boolean(),
    })
    .strict(),
  z
    .object({ action: z.literal("delete"), id: z.string().min(1).max(200) })
    .strict(),
  z.object({ action: z.literal("clear"), confirmed: z.literal(true) }).strict(),
]);
export type MemoryChange = z.infer<typeof memoryChangeSchema>;
export const memoryCommandSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("settings") }).strict(),
  z
    .object({
      action: z.literal("setEnabled"),
      enabled: z.boolean(),
      revision: z.string(),
    })
    .strict(),
  z
    .object({
      action: z.literal("list"),
      scope: z.enum(["personal", "project"]),
      resource: memoryResourceSchema,
      offset: memoryOffsetSchema.optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("change"),
      scope: z.enum(["personal", "project"]),
      resource: memoryResourceSchema,
      revision: z.string(),
      change: memoryChangeSchema,
    })
    .strict(),
]);
export type MemoryCommand = z.infer<typeof memoryCommandSchema>;
export const memoryResultSchema = z
  .object({
    snapshot: memorySnapshotSchema,
  })
  .strict();
export type MemoryResult = z.infer<typeof memoryResultSchema>;
export const MEMORY_SECRET =
  /(?:sk-[\w-]{16,}|bearer\s+\S+|(?:api[_ -]?key|password|密码|密钥|token)\s*[:=：]\s*\S+|-----BEGIN)/iu;
