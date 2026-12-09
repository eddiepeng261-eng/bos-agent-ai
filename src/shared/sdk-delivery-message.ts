import { z } from "zod";
import { MAX_ATTACHMENTS } from "./attachments";

export const deliveryMessagePrefix = "BOSAGENT_DELIVERY_V1\n";
const identity = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/);
export const deliveryIdentitySchema = z
  .object({ turn_id: identity, response_id: identity })
  .strict();
const deliverySchema = deliveryIdentitySchema
  .extend({
    version: z.literal(1),
    delivery_id: identity,
    files: z
      .array(
        z
          .object({
            message_id: z.string().min(1).max(200),
            type: z.union([z.literal(1), z.literal(4), z.literal(5)]),
          })
          .strict(),
      )
      .min(1)
      .max(MAX_ATTACHMENTS),
  })
  .strict()
  .refine(
    (value) =>
      new Set(value.files.map((file) => file.message_id)).size ===
      value.files.length,
  );
export type SdkDeliveryMessage = z.infer<typeof deliverySchema>;

/** Only confirmed SDK media IDs travel here. Files retain their native messages. */
export function encodeDeliveryMessage(value: SdkDeliveryMessage): string {
  return deliveryMessagePrefix + JSON.stringify(deliverySchema.parse(value));
}
export function parseDeliveryMessage(text: string): SdkDeliveryMessage | null {
  if (!text.startsWith(deliveryMessagePrefix) || text.length > 16_000)
    return null;
  try {
    const result = deliverySchema.safeParse(
      JSON.parse(text.slice(deliveryMessagePrefix.length)),
    );
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}
