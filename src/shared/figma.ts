import { z } from "zod";

const revision = z.number().int().nonnegative();
export const figmaSnapshotSchema = z
  .object({
    configured: z.boolean(),
    revision,
    account: z
      .object({ id: z.string(), name: z.string() })
      .strict()
      .readonly()
      .nullable(),
    verifiedAt: z.string().nullable(),
  })
  .strict()
  .readonly();
export type FigmaSnapshot = z.infer<typeof figmaSnapshotSchema>;
export const figmaCommandSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("read") }).strict(),
  z
    .object({
      action: z.literal("save"),
      revision,
      requestId: z.string().uuid(),
      token: z
        .string()
        .trim()
        .min(1)
        .max(4096)
        .refine((s) => !/[\s\u0000]/.test(s)),
    })
    .strict(),
  z
    .object({
      action: z.literal("verify"),
      revision,
      requestId: z.string().uuid(),
    })
    .strict(),
  z.object({ action: z.literal("disconnect"), revision }).strict(),
  z
    .object({ action: z.literal("cancel"), requestId: z.string().uuid() })
    .strict(),
]);
export type FigmaCommand = z.infer<typeof figmaCommandSchema>;
export const figmaErrorSchema = z
  .object({
    code: z.enum([
      "figma_not_configured",
      "invalid_link",
      "permission_denied",
      "not_found",
      "rate_limited",
      "render_failed",
      "too_large",
      "network_failed",
      "cancelled",
      "timed_out",
      "conflict",
      "busy",
      "secure_storage_failed",
    ]),
    message: z.string().max(500),
    retryAfter: z.number().int().nonnegative().optional(),
  })
  .strict()
  .readonly();
export type FigmaError = z.infer<typeof figmaErrorSchema>;
export const figmaDiagnosticSchema = z
  .object({
    action: z.enum(["save", "verify", "disconnect", "design"]),
    outcome: z.enum(["succeeded", "failed", "cancelled"]),
    code: figmaErrorSchema.unwrap().shape.code.optional(),
  })
  .strict();
export type FigmaDiagnostic = z.infer<typeof figmaDiagnosticSchema>;
export const figmaResultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), snapshot: figmaSnapshotSchema }).strict(),
  z.object({ ok: z.literal(false), error: figmaErrorSchema }).strict(),
]);
export type FigmaResult = z.infer<typeof figmaResultSchema>;
export const figmaToolParamsSchema = z
  .object({
    url: z.string().max(2048),
    nodeId: z
      .string()
      .regex(/^\d+:\d+$/)
      .optional(),
  })
  .strict();
export type FigmaToolParams = z.infer<typeof figmaToolParamsSchema>;
export const figmaDesignResultSchema = z.union([
  z.object({ ok: z.literal(false), error: figmaErrorSchema }).strict(),
  z
    .object({
      ok: z.literal(true),
      kind: z.literal("nodes"),
      fileKey: z.string(),
      nodes: z
        .array(
          z
            .object({ id: z.string(), name: z.string(), type: z.string() })
            .strict(),
        )
        .max(500),
    })
    .strict(),
  z
    .object({
      ok: z.literal(true),
      kind: z.literal("design"),
      source: z
        .object({
          url: z.string(),
          nodeId: z.string(),
          version: z.string(),
          readAt: z.string(),
        })
        .strict(),
      context: z.string().max(262144),
      image: z
        .object({
          mimeType: z.literal("image/png"),
          data: z.string().max(7_000_000),
        })
        .strict(),
    })
    .strict(),
]);
export type FigmaDesignResult = z.infer<typeof figmaDesignResultSchema>;
