import { z } from "zod";

export const trustedFolderSchema = z.object({
  path: z.string().min(1).max(4096),
  dev: z.string(), ino: z.string(), birthtimeNs: z.string(),
  policyVersion: z.literal(1),
}).strict();
export type TrustedFolder = z.infer<typeof trustedFolderSchema>;
export const folderTrustCommandSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("prepare"), path: z.string().min(1).max(4096), projectEdit: z.literal(true).optional() }).strict(),
  z.object({ action: z.literal("respond"), id: z.string().uuid(), allow: z.boolean() }).strict(),
]);
export const folderTrustResultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("trusted"), path: z.string() }).strict(),
  z.object({ status: z.literal("confirmation-required"), id: z.string().uuid(), path: z.string() }).strict(),
  z.object({ status: z.literal("confirmed"), id: z.string().uuid(), path: z.string() }).strict(),
  z.object({ status: z.literal("cancelled") }).strict(),
]);
export type FolderTrustCommand = z.infer<typeof folderTrustCommandSchema>;
export type FolderTrustResult = z.infer<typeof folderTrustResultSchema>;
export type FolderTrustConfirmation = Extract<FolderTrustResult, { status: "confirmation-required" }>;
