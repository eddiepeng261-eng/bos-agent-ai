import { z } from "zod";

export const deviceResourceSchema = z
  .object({
    pcDeviceId: z.string().nullable(),
    pcBindingId: z.string().nullable(),
  })
  .strict()
  .readonly();
export type DeviceResource = z.infer<typeof deviceResourceSchema>;
