import { z } from "zod";
import { BindingAction, BindingError, BindingPhase } from "./enums/main";

// A callback is copied by FFI before it reaches this process-local event stream.
export type SdkJson =
  | null
  | boolean
  | number
  | string
  | readonly SdkJson[]
  | { readonly [key: string]: SdkJson };
export type SdkPush = Readonly<{
  sequence: number;
  type: number;
  payload: Readonly<Record<string, SdkJson>>;
}>;
export const sdkPushSchema = z.object({
  sequence: z.number().int().positive(),
  type: z.number().int().nonnegative(),
  payload: z.record(z.string(), z.json()),
});
export const bindingRoundSchema = z
  .object({
    id: z.string(),
    pcDeviceId: z.string(),
    qrcode: z.string(),
    bindingCode: z
      .string()
      .regex(/^\d{6}$/)
      .nullable(),
    qrExpiresAt: z.number(),
    codeExpiresAt: z.number().nullable(),
    serverOffsetMs: z.number(),
    qrExpired: z.boolean(),
    codeExpired: z.boolean(),
  })
  .readonly();
export const bindingConfirmationSchema = z
  .object({
    requestId: z.string(),
    pcDeviceId: z.string(),
    pcDeviceName: z.string(),
    appDeviceId: z.string(),
    appDeviceName: z.string(),
    accountId: z.string(),
    accountName: z.string(),
    avatar: z.string(),
    expiresAt: z.number().nullable(),
  })
  .readonly();
export type BindingConfirmation = z.infer<typeof bindingConfirmationSchema>;
export const bindingSnapshotSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    phase: z.enum(BindingPhase),
    attemptId: z.string().nullable(),
    pcDeviceId: z.string().nullable(),
    pcBindingId: z.string().nullable(),
    confirmation: bindingConfirmationSchema.nullable(),
    round: bindingRoundSchema.nullable(),
    error: z.enum(BindingError).nullable(),
    errorCode: z.number().nullable(),
    // Invalidates SDK-backed reads after ID remapping; OMP storage is separate.
    dataRevision: z.number().int().nonnegative(),
  })
  .readonly();
export type BindingSnapshot = z.infer<typeof bindingSnapshotSchema>;
export type BindingRound = z.infer<typeof bindingRoundSchema>;
export const bindingCommandSchema = z.union([
  z.object({ action: z.literal(BindingAction.Start) }).strict(),
  z
    .object({
      action: z.literal(BindingAction.Confirm),
      requestId: z.string().regex(/^\d+$/),
      decision: z.union([z.literal(1), z.literal(2)]),
    })
    .strict(),
  z
    .object({
      action: z.literal(BindingAction.CancelRound),
      attemptId: z.string(),
    })
    .strict(),
  z
    .object({
      action: z.literal(BindingAction.Authorize),
      appDeviceId: z.string().regex(/^\d+$/),
      pcBindingId: z.string().regex(/^\d+$/),
      requestId: z.string().regex(/^\d+$/),
      bindingVersion: z.string().regex(/^\d+$/),
      expectedStatus: z.union([z.literal(0), z.literal(3)]),
      decision: z.union([z.literal(1), z.literal(2)]),
      dataRevision: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      action: z.literal(BindingAction.Unbind),
      pcDeviceId: z.string().regex(/^\d+$/),
      pcBindingId: z.string().regex(/^\d+$/),
      scope: z.literal(1),
    })
    .strict(),
  z
    .object({
      action: z.literal(BindingAction.Unbind),
      pcDeviceId: z.string().regex(/^\d+$/),
      pcBindingId: z.string().regex(/^\d+$/),
      scope: z.literal(2),
      appDeviceId: z.string().regex(/^\d+$/),
      bindingVersion: z.string().regex(/^\d+$/),
    })
    .strict(),
]);
export type BindingCommand = z.infer<typeof bindingCommandSchema>;
export const bindingResultSchema = z.object({
  ok: z.boolean(),
  snapshot: bindingSnapshotSchema,
});
export type BindingResult = z.infer<typeof bindingResultSchema>;
export function emptyBindingSnapshot(): BindingSnapshot {
  return {
    revision: 0,
    phase: BindingPhase.Unavailable,
    attemptId: null,
    pcDeviceId: null,
    pcBindingId: null,
    confirmation: null,
    round: null,
    error: BindingError.Unavailable,
    errorCode: null,
    dataRevision: 0,
  };
}
