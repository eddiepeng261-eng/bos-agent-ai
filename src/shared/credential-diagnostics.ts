import { z } from "zod";

/** Only bounded classifications and actual native status numbers; never error text. */
export const credentialStorageFactSchema = z.object({
  operationId: z.string().uuid(),
  store: z.enum(["credential-store", "oauth-vault"]),
  // Keep historical probe records readable; the application no longer emits probes.
  operation: z.enum(["availability", "encrypt", "decrypt", "probe", "record_read", "record_list", "record_write", "key_create"]),
  outcome: z.enum(["failed", "recovered", "succeeded"]),
  packaged: z.boolean(),
  identityRef: z.string().regex(/^[a-f0-9]{64}$/),
  reasonCode: z.enum(["unavailable", "access_denied", "cancelled", "invalid_ciphertext", "decrypt_failed", "encrypt_failed", "permission_denied", "record_invalid", "root_key_missing", "root_key_invalid", "file_access_failed", "unknown"]),
  errorType: z.enum(["Error", "TypeError", "RangeError", "other"]).optional(),
  nativeCode: z.number().int().min(-2147483648).max(2147483647).optional(),
  cipherVersion: z.enum(["v10", "v11", "other"]).optional(),
}).strict().readonly();
export type CredentialStorageFact = z.infer<typeof credentialStorageFactSchema>;
export interface CredentialDiagnosticsFields {
  "host.credential_storage": CredentialStorageFact;
}
