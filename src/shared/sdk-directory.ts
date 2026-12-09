import { z } from "zod";
import { sdkConversationItemSchema } from "./sdk-conversations";
export const SIDEBAR_PAGE_SIZE = 10;
export const SDK_DIRECTORY_CHANNEL = "bosagent:sdk-directory";
export const SDK_DIRECTORY_EVENT = "bosagent:sdk-directory-updated";
export const sdkDirectoryScopeSchema = z
  .string()
  .regex(/^(pin|pin-project|recent|today|earlier|project:[1-9]\d*)$/)
  .max(80);
export const sdkDirectoryRangeSchema = z
  .object({
    scope: sdkDirectoryScopeSchema,
    start: z.number().int().nonnegative(),
    end: z.number().int().nonnegative(),
  })
  .strict()
  .refine((value) => value.end > value.start && value.end - value.start <= 120);
export const sdkDirectoryRequestSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("activate"),
      mode: z.union([z.literal(1), z.literal(2)]),
    })
    .strict(),
  z
    .object({
      action: z.literal("viewport"),
      token: z.string().uuid(),
      ranges: z
        .array(sdkDirectoryRangeSchema)
        .max(12)
        .refine(
          (ranges) =>
            ranges.reduce(
              (sum, range) =>
                sum + range.end - Math.floor(range.start / 20) * 20,
              0,
            ) <= 120,
        ),
    })
    .strict(),
  z.object({
    action: z.literal("projectPage"),
    token: z.string().uuid(),
    page: z.number().int().min(1).max(100_000),
    pageSize: z.literal(SIDEBAR_PAGE_SIZE),
  }).strict(),
  z.object({ action: z.literal("refresh"), token: z.string().uuid() }).strict(),
  z
    .object({ action: z.literal("deactivate"), token: z.string().uuid() })
    .strict(),
]);
export type SdkDirectoryRequest = z.infer<typeof sdkDirectoryRequestSchema>;
export const sdkDirectorySnapshotSchema = z
  .object({
    token: z.string().uuid(),
    revision: z.number().int().nonnegative(),
    mode: z.union([z.literal(1), z.literal(2)]),
    lists: z
      .array(
        z
          .object({
            scope: sdkDirectoryScopeSchema,
            count: z.number().int().nonnegative().nullable(),
            loading: z.boolean(),
            error: z.boolean(),
          })
          .strict()
          .readonly(),
      )
      .readonly(),
    pinnedProjects: z.array(z.object({
      position: z.number().int().nonnegative(),
      id: z.string().regex(/^[1-9]\d*$/),
      name: z.string().min(1).max(120),
    }).strict().readonly()).max(120).readonly().optional(),
    projectPage: z.object({
      ids: z.array(z.string().regex(/^[1-9]\d*$/)).max(20).readonly(),
      hasMore: z.boolean(),
    }).strict().readonly().optional(),
    rows: z
      .array(
        z
          .object({
            scope: sdkDirectoryScopeSchema,
            position: z.number().int().nonnegative(),
            feed: sdkConversationItemSchema,
          })
          .strict()
          .readonly(),
      )
      .max(240)
      .readonly(),
  })
  .strict()
  .readonly();
export type SdkDirectorySnapshot = z.infer<typeof sdkDirectorySnapshotSchema>;
export interface SdkDirectoryBridge {
  readSdkDirectory(request: SdkDirectoryRequest): Promise<SdkDirectorySnapshot>;
  onSdkDirectory(
    listener: (snapshot: SdkDirectorySnapshot) => void,
  ): () => void;
}
