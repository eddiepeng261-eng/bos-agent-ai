import type { AuthSnapshot } from "./auth-types.js";

type ConnectionError = NonNullable<NonNullable<AuthSnapshot["connectionResult"]>["error"]>;
type NetworkStage = NonNullable<NonNullable<AuthSnapshot["connectionResult"]>["stage"]>;

/**
 * The user-facing message key for a failed connection.
 *
 * A timeout is not actionable on its own: the same code covers a TCP handshake
 * that never completed and a service that accepted the request but never
 * replied. Only the observed stage tells the user whether to check the network
 * or retry the service, so it selects the message.
 */
export function connectionErrorKey(error: ConnectionError, stage?: NetworkStage): string {
  if (error !== "timeout") return error;
  // The request never reached the host: DNS, proxy or egress is the problem.
  if (stage === "dispatch" || stage === "connect" || stage === "tls" || stage === "connect_or_headers")
    return "timeoutConnect";
  return "timeout";
}
