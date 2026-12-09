import { z } from "zod";
import { processMessagePrefix } from "./sdk-process-message";

/** Independent extension, not a new process V1 kind. The outer control marker
 * keeps old PC/App readers from exposing the payload as assistant prose.
 * Transport callers must verify sender, parent Feed and reply ownership first. */
export const agentActivityPrefix = processMessagePrefix + "BOSAGENT_AGENT_ACTIVITY_V1\n";
const id = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/);
const anchor = z.discriminatedUnion("kind", [
  z.strictObject({kind: z.literal("tool"), id}),
  ...(["thinking", "text"] as const).map(kind => z.strictObject({kind: z.literal(kind), id,
    offset: z.number().int().min(0).max(2_147_483_647),
    prefix_sha256: z.string().regex(/^[a-f0-9]{64}$/),
  })),
]);
const base = {
  version: z.literal(1),
  turn_id: id,
  run_ref: id,
  record_id: z.string().uuid(),
  event_index: z.number().int().min(1).max(2_147_483_647),
  agent_ref: z.string().uuid(),
  round_id: z.string().uuid(),
  entry_record_id: z.string().uuid(),
  child_run_ref: id,
  /** Last operation observed at acceptance time; null means before all steps.
   * Content offsets count UTF-16 code units and hash the retained UTF-8 prefix.
   * IDs are persisted part/tool IDs, never SDK positions or timestamps. */
  anchor: anchor.nullable(),
};
export const agentActivitySchema = z.discriminatedUnion("kind", [
  z.strictObject({...base, kind: z.literal("started")}),
  z.strictObject({...base, kind: z.literal("finished"),
    outcome: z.enum(["completed", "failed", "stopped", "interrupted", "unknown"])}),
]);
export type SdkAgentActivity = z.infer<typeof agentActivitySchema>;
export type AgentActivityAnchor = SdkAgentActivity["anchor"];

export function encodeAgentActivity(value: SdkAgentActivity): string {
  return agentActivityPrefix + JSON.stringify(agentActivitySchema.parse(value))
    .replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
}

/** Parse only verified SDK plaintext; invalid/unknown extensions are not prose. */
export function parseAgentActivity(text: string): SdkAgentActivity | null {
  if (!text.startsWith(agentActivityPrefix) || text.length > 10_000) return null;
  try {
    const parsed = agentActivitySchema.safeParse(JSON.parse(text.slice(agentActivityPrefix.length)));
    return parsed.success ? parsed.data : null;
  } catch { return null; }
}
