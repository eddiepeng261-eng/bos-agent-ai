import { z } from "zod";
import { sdkDecimalId, type AppAuthorization } from "./sdk-app-authorizations";

export const deviceAuthorizationTargetSchema = z
  .object({
    kind: z.literal("deviceAuthorization"),
    pcDeviceId: sdkDecimalId,
    pcBindingId: sdkDecimalId,
    appDeviceId: sdkDecimalId,
    requestId: sdkDecimalId,
    bindingVersion: sdkDecimalId,
  })
  .strict()
  .readonly();
export type DeviceAuthorizationTarget = z.infer<
  typeof deviceAuthorizationTargetSchema
>;

export function pendingAuthorizationTarget(
  device: AppAuthorization,
): DeviceAuthorizationTarget | null {
  if (!device.requestId || (device.status !== 0 && device.status !== 3))
    return null;
  return {
    kind: "deviceAuthorization",
    pcDeviceId: device.pcDeviceId,
    pcBindingId: device.pcBindingId,
    appDeviceId: device.appDeviceId,
    requestId: device.requestId,
    bindingVersion: device.bindingVersion,
  };
}
export function authorizationNoticeKey(
  target: DeviceAuthorizationTarget,
): string {
  return [
    target.pcDeviceId,
    target.pcBindingId,
    target.appDeviceId,
    target.requestId,
    target.bindingVersion,
  ].join(":");
}
export function matchesAuthorization(
  target: DeviceAuthorizationTarget,
  device: AppAuthorization,
): boolean {
  const pending = pendingAuthorizationTarget(device);
  return (
    pending !== null &&
    authorizationNoticeKey(target) === authorizationNoticeKey(pending)
  );
}
