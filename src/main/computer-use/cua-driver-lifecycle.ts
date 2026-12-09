import { createHash } from "node:crypto";
import type { CuaDriverClientOptions } from "./cua-driver";

type Run = NonNullable<CuaDriverClientOptions["run"]>;
export type DriverStopResult = { confirmed: boolean; reason?: string };
const DEADLINE_MS = 5_000;

/** Stable, opaque Driver session label per run. */
export function cuaSessionLabel(sessionId: string, runId: string): string {
  return `b${createHash("sha256").update(sessionId).update("\0").update(runId).digest("hex").slice(0, 12)}`;
}

/** Input, display-only capture and preview each own a separate Driver session. */
export function cuaSessionLabels(sessionId: string, runId: string): string[] {
  const base = cuaSessionLabel(sessionId, runId);
  return [base, `${base}c`, `${base}p`];
}

/** End lifecycle resources and revoke authorization independently for every label. */
export async function endDriverSessions(bin: string, socket: string, labels: readonly string[], run: Run): Promise<DriverStopResult> {
  let confirmed = true;
  for (const session of new Set(labels)) {
    try {
      const ended = await run(bin, ["call", "end_session", "--socket", socket], JSON.stringify({ session }), DEADLINE_MS);
      if (ended.code !== 0) confirmed = false;
    } catch { confirmed = false; }
    try {
      const revoked = await run(bin, ["revoke", "--session", session, "--socket", socket], null, DEADLINE_MS);
      if (revoked.code !== 0) confirmed = false;
    } catch { confirmed = false; }
  }
  return confirmed ? { confirmed: true } : { confirmed: false, reason: "revoke_failed" };
}

/** An expected PID and private socket prevent stopping another client's service. */
export async function stopDriverDaemon(bin: string, socket: string, pid: number, run: Run): Promise<DriverStopResult> {
  try {
    const result = await run(bin, ["stop", "--socket", socket, "--expected-pid", String(pid)], null, DEADLINE_MS);
    return result.code === 0 ? { confirmed: true } : { confirmed: false, reason: "stop_failed" };
  } catch { return { confirmed: false, reason: "stop_failed" }; }
}
