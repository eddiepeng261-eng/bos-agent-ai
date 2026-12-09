import { createHash } from "node:crypto";
import type { AgentActivityAnchor } from "../../shared/sdk-agent-activity";

export type ActivityOperation = Readonly<
  {kind: "tool"; id: string} | {kind: "thinking" | "text"; id: string; text: string}
>;
export type ActivityBoundary = Readonly<{step: number; offset: number}>;

/** Input must be the already verified native operation sequence for this one
 * parent/thread/turn/run. This validates position only, never SDK ownership.
 * A summary replacement or ambiguous identity invalidates the anchor. No SDK
 * arrival order, timestamps, tool names or approximate offsets are consulted. */
export function resolveActivityAnchor(
  anchor: AgentActivityAnchor, operations: readonly ActivityOperation[],
): ActivityBoundary | null {
  if (!anchor) return {step: 0, offset: 0};
  const matches = operations.flatMap((operation, step) => operation.id === anchor.id ? [{operation, step}] : []);
  if (matches.length !== 1) return null;
  const {operation, step} = matches[0]!;
  if (operation.kind !== anchor.kind) return null;
  if (anchor.kind === "tool") return {step: step + 1, offset: 0};
  if (operation.kind === "tool" || anchor.offset > operation.text.length) return null;
  const prefix = operation.text.slice(0, anchor.offset);
  if (createHash("sha256").update(prefix, "utf8").digest("hex") !== anchor.prefix_sha256) return null;
  return anchor.offset === operation.text.length ? {step: step + 1, offset: 0} : {step, offset: anchor.offset};
}
