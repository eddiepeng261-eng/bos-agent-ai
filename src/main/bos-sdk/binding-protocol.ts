import { z } from "zod";
import { BindingError } from "../../shared/enums/main";
import { SdkBindingError, SdkResultCode } from "../../shared/enums/sdk";
import type { AppAccount, AppAuthorization } from "../../shared/sdk-app-authorizations";
import { sdkDecimalId as id } from "../../shared/sdk-app-authorizations";
export const bindingEnvelope = z.object({
  code: z.number().int(),
  data: z.unknown().optional(),
});

export type BindingEnvelopeResult =
  | { ok: true; envelope: z.infer<typeof bindingEnvelope> }
  | {
      ok: false;
      error: (typeof BindingError)[keyof typeof BindingError];
      errorCode: number | null;
    };

export function parseBindingEnvelope(raw: string): BindingEnvelopeResult {
  let result: z.infer<typeof bindingEnvelope>;
  try {
    result = bindingEnvelope.parse(JSON.parse(raw));
  } catch {
    return { ok: false, error: BindingError.InvalidResponse, errorCode: null };
  }
  if (result.code === SdkResultCode.Ok) return { ok: true, envelope: result };
  const error =
    result.code === SdkBindingError.ActiveRound
      ? BindingError.ActiveRound
      : result.code === SdkBindingError.AlreadyBound
        ? BindingError.AlreadyBound
        : result.code === SdkBindingError.AttemptsExhausted
          ? BindingError.AttemptsExhausted
          : [SdkBindingError.QrcodeExpired, SdkBindingError.CodeExpired].some(
                (code) => code === result.code,
              )
            ? BindingError.Expired
            : BindingError.RequestFailed;
  return { ok: false, error, errorCode: result.code };
}
const contact = z.string().trim().min(1).optional().catch(undefined);
const accountWire = z.object({
  user_id: id,
  name: z.string(),
  avatar: z.string(),
});
export const appAuthorizationWire = z.object({
  pc_device_id: id,
  pc_binding_id: id,
  app_device_id: id,
  device_name: z.string(),
  status: z.union([
    z.literal(0),
    z.literal(1),
    z.literal(2),
    z.literal(3),
    z.literal(4),
  ]),
  binding_version: id,
  request_id: id.optional(),
  requested_at_ms: z.number().int().nonnegative().optional(),
  app_account: accountWire
    .extend({ email: contact, phone: contact })
    .optional()
    .catch(undefined),
});
export function boundAppAccount(
  rows: readonly z.infer<typeof appAuthorizationWire>[],
): AppAccount | undefined {
  const profiles = rows.flatMap((row) =>
    row.status === 1 && row.app_account ? [row.app_account] : [],
  );
  const first = profiles[0];
  if (!first || profiles.some((profile) => profile.user_id !== first.user_id)) return;
  const email = profiles.find((profile) => profile.email)?.email;
  const phone = profiles.find((profile) => profile.phone)?.phone;
  return {
    userId: first.user_id,
    name: profiles.find((profile) => profile.name.trim())?.name ?? "",
    avatar: profiles.find((profile) => profile.avatar.trim())?.avatar ?? "",
    ...(email && { email }),
    ...(phone && { phone }),
  };
}

export function appAuthorization(
  data: z.infer<typeof appAuthorizationWire>,
): AppAuthorization {
  return {
    pcDeviceId: data.pc_device_id,
    pcBindingId: data.pc_binding_id,
    appDeviceId: data.app_device_id,
    name: data.device_name,
    status: data.status,
    bindingVersion: data.binding_version,
    requestId: data.request_id,
    requestedAtMs: data.requested_at_ms,
  };
}
export const confirmationWire = z.object({
  request_id: id,
  pc_device_id: id,
  pc_device_name: z.string(),
  app_device_id: id,
  app_device_name: z.string(),
  status: z.literal(7),
  user_info: accountWire,
  qr_expires_at: z.string().datetime({ offset: true }).optional(),
  server_time: z.string().datetime({ offset: true }).optional(),
});
export const cancellationWire = z.object({
  request_id: id,
  pc_device_id: id,
  status: z.literal(4),
  qr_expires_at: z.string().datetime({ offset: true }).optional(),
  server_time: z.string().datetime({ offset: true }).optional(),
});
export const confirmationResult = z.discriminatedUnion("status", [
  z.object({
    request_id: id,
    pc_device_id: id,
    app_device_id: id,
    status: z.literal(3),
    pc_binding_id: id,
  }),
  z.object({
    request_id: id.optional(),
    pc_device_id: id.optional(),
    app_device_id: id.optional(),
    status: z.literal(4),
    pc_binding_id: id.optional(),
  }),
]);
const unbindScope = z.union([z.literal(1), z.literal(2)]);
export const unbindResult = z
  .object({
    pc_device_id: id.optional(),
    pc_binding_id: id.optional(),
    requested_scope: unbindScope.optional(),
    effective_scope: unbindScope.optional(),
    scope: unbindScope.optional(),
    app_device_id: id.optional(),
    binding_version: id.optional(),
    status: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  })
  .refine(
    (data) => data.effective_scope !== undefined || data.scope !== undefined,
  )
  .transform((data) => ({
    ...data,
    effective_scope: (data.effective_scope ?? data.scope)!,
  }));

export const bindingRoundWire = z.object({
  pc_device_id: z.string().min(1),
  qrcode_payload: z
    .object({ pc_device_id: z.string().min(1), qr_token: z.string().min(1) })
    .passthrough(),
  binding_code: z.string().regex(/^\d{6}$/),
  qr_expires_at: z.string().datetime({ offset: true }),
  code_expires_at: z
    .union([z.string().datetime({ offset: true }), z.literal("")])
    .optional(),
  server_time: z.string().datetime({ offset: true }),
});

export const bindingRoundUpdateWire = bindingRoundWire.partial();
