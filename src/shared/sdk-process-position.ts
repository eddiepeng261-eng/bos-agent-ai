import { z } from "zod";
import { processMessagePrefix } from "./sdk-process-message";

// The V1 outer prefix keeps this out of old PC process parsing; older App
// builds may still render an unavailable placeholder. Writer activation is separate.
// Position must travel in the encrypted text, never unauthenticated SDK ext.
export const processPositionPrefix = processMessagePrefix + "BOSAGENT_PROCESS_POSITION_V1\n";
const id = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/);
export const processPositionSchema = z.strictObject({
  version: z.literal(1),
  turn_id: id,
  run_ref: id,
  record_id: z.string().uuid(),
  step_index: z.number().int().safe().nonnegative(),
  tool_call_id: id,
  tool_record_id: z.string().uuid(),
});
export type SdkProcessPosition = z.infer<typeof processPositionSchema>;

export function encodeProcessPosition(position: SdkProcessPosition): string {
  return processPositionPrefix + JSON.stringify(processPositionSchema.parse(position));
}
/** Syntax only. Source eligibility and exact tool/scope binding belong to readers. */
export function parseProcessPosition(text: string): SdkProcessPosition | null {
  if (!text.startsWith(processPositionPrefix) || text.length > 10000) return null;
  try {
    const parsed = processPositionSchema.safeParse(JSON.parse(text.slice(processPositionPrefix.length)));
    return parsed.success ? parsed.data : null;
  } catch { return null; }
}
