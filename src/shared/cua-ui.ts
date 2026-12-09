import { z } from "zod";
import { cuaInstallationSchema, cuaPreviewStateSchema, type CuaPreviewState } from "./cua-computer";

/**
 * Cua-owned `computerUse` UI commands. They live apart from the browser host
 * commands so neither the browser schema nor this module keeps growing.
 * Every field is a strict identity; Main re-verifies it against live facts.
 */
/** Fixed, non-freeform reasons for a one-way native-stream downgrade. */
export const cuaPreviewFallbackReasonSchema = z.enum([
  "prepare_failed",
  "permission_denied",
  "capture_failed",
  "no_first_frame",
  "track_ended",
  "target_closed",
]);
export type CuaPreviewFallbackReason = z.infer<typeof cuaPreviewFallbackReasonSchema>;

/** Shared stream protocol values; Main, the media host and the Panel agree. */
export const CUA_STREAM_GRANT_TTL_MS = 10_000;
export const CUA_STREAM_FIRST_FRAME_TIMEOUT_MS = 8_000;
export const CUA_STREAM_TARGET_CHECK_MS = 3_000;
export const CUA_STREAM_MAX_EDGE = 960;
export const CUA_STREAM_MAX_FPS = 10;

export const computerUseCuaCommandSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("cuaInstallation") }).strict(),
  z.object({ action: z.literal("requestCuaPermission"), target: z.enum(["driver", "bosagent"]) }).strict(),
  z
    .object({
      action: z.literal("attachCuaPreview"),
      sessionId: z.string().uuid(),
      previewId: z.string().uuid(),
      viewerId: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      action: z.literal("detachCuaPreview"),
      sessionId: z.string().uuid(),
      previewId: z.string().uuid(),
      viewerId: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      action: z.literal("cuaPreviewFrame"),
      sessionId: z.string().uuid(),
      previewId: z.string().uuid(),
      ownerEpoch: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      action: z.literal("dismissCuaPreview"),
      sessionId: z.string().uuid(),
      previewId: z.string().uuid(),
    })
    .strict(),
  // The renderer never supplies a window id, pid or title: Main resolves the
  // exact target from the live preview entry and registers a one-time grant.
  z
    .object({
      action: z.literal("prepareCuaPreviewStream"),
      sessionId: z.string().uuid(),
      previewId: z.string().uuid(),
      ownerEpoch: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      action: z.literal("fallbackCuaPreview"),
      sessionId: z.string().uuid(),
      previewId: z.string().uuid(),
      ownerEpoch: z.number().int().nonnegative(),
      reason: cuaPreviewFallbackReasonSchema,
    })
    .strict(),
]);
export type ComputerUseCuaCommand = z.infer<typeof computerUseCuaCommandSchema>;

/** Results only these commands can produce. */
export const computerUseCuaResultSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("cuaInstallation"), installation: cuaInstallationSchema }).strict(),
  z.object({ kind: z.literal("cuaPermissionRequest"), status: z.enum(["requestSent", "alreadyGranted"]) }).strict(),
  z
    .object({
      kind: z.literal("cuaPreviewFrame"),
      frame: z
        .object({
          mimeType: z.literal("image/png"),
          data: z.string().min(1).max(2_000_000),
          width: z.number().int().nonnegative(),
          height: z.number().int().nonnegative(),
          capturedAt: z.string().max(40),
        })
        .strict()
        .nullable(),
      })
      .strict(),
  z.object({ kind: z.literal("cuaPreviewStreamGrant"), granted: z.boolean(), reason: cuaPreviewFallbackReasonSchema.optional() }).strict(),
  z.object({ kind: z.literal("cuaPreviewFallback"), fallback: z.boolean() }).strict(),
]);
export type ComputerUseCuaResult = z.infer<typeof computerUseCuaResultSchema>;

export const COMPUTER_USE_CUA_ACTIONS = [
  "cuaInstallation",
  "requestCuaPermission",
  "attachCuaPreview",
  "detachCuaPreview",
  "cuaPreviewFrame",
  "dismissCuaPreview",
  "prepareCuaPreviewStream",
  "fallbackCuaPreview",
] as const;
export type ComputerUseCuaAction = (typeof COMPUTER_USE_CUA_ACTIONS)[number];

const CUA_ACTION_SET = new Set<string>(COMPUTER_USE_CUA_ACTIONS);

/** Route a parsed `computerUse` command to the desktop backend, or the host. */
export function isCuaUiAction(action: string): action is ComputerUseCuaAction {
  return CUA_ACTION_SET.has(action);
}

/** Narrows any merged `computerUse` union to the Cua-owned branches. */
export function isCuaCommand<T extends { action: string }>(
  command: T,
): command is Extract<T, { action: ComputerUseCuaAction }> {
  return CUA_ACTION_SET.has(command.action);
}

/** The preview metadata Main publishes with every snapshot. */
export const cuaPreviewSnapshotSchema = cuaPreviewStateSchema;

/**
 * The preview is the only Cua fact the snapshot carries: installation is
 * delivered by its own UI command so this long-standing schema stays in budget.
 */
export const cuaSnapshotFields = { cuaPreview: cuaPreviewStateSchema.nullable().default(null) };
export type CuaSnapshotFields = { readonly cuaPreview: Readonly<CuaPreviewState> | null };

/** Option arrays merged into the long-standing schemas, which stay in budget. */
export const cuaCommandOptions = computerUseCuaCommandSchema.options;
export const cuaResultOptions = computerUseCuaResultSchema.options;
