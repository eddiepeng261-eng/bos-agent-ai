import { z } from "zod";
export const sdkDecimalId = z.string().regex(/^\d+$/);
export const appAuthorizationSchema = z
  .object({
    pcDeviceId: sdkDecimalId,
    pcBindingId: sdkDecimalId,
    appDeviceId: sdkDecimalId,
    name: z.string(),
    status: z.union([
      z.literal(0),
      z.literal(1),
      z.literal(2),
      z.literal(3),
      z.literal(4),
    ]),
    bindingVersion: sdkDecimalId,
    requestId: sdkDecimalId.optional(),
    requestedAtMs: z.number().int().nonnegative().optional(),
  })
  .strict()
  .readonly();
export type AppAuthorization = z.infer<typeof appAuthorizationSchema>;
const appAccountSchema = z.object({
  userId: sdkDecimalId,
  name: z.string(),
  avatar: z.string(),
  email: z.string().optional(),
  phone: z.string().optional(),
}).strict().readonly();
export type AppAccount = z.infer<typeof appAccountSchema>;

export const appAuthorizationListSchema = z
  .object({
    status: z.literal("ok"),
    devices: z.array(appAuthorizationSchema).readonly(),
    account: appAccountSchema.optional(),
  })
  .strict()
  .readonly();
export type AppAuthorizationList = z.infer<typeof appAuthorizationListSchema>;
