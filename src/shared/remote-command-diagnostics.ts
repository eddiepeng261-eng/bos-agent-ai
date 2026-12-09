import { z } from "zod";
import { remoteCommandNames } from "./remote-command";

// Fixed metadata only: no command bodies, tool arguments, credentials or paths.
export const remoteCommandDiagnosticSchema = z.object({
  command: z.enum(remoteCommandNames),
  phase: z.enum(["received", "duplicate", "completed", "result_sent", "result_failed", "failed"]),
  outcome: z.enum(["accepted", "rejected", "unknown"]).optional(),
}).strict();
export type RemoteCommandDiagnostic = z.infer<typeof remoteCommandDiagnosticSchema>;
