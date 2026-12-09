import type { CuaDriverClient } from "./cua-driver";
import { CuaDriverFault, CuaPartialActivationFault } from "./cua-driver-errors";
import { structuredOf, type WindowEntry } from "./cua-catalog";
import type { CuaDiagnostics } from "./cua-diagnostics";
import { requestCuaAppReopen } from "./cua-app-reopen";

/** Main supplies the already approved exact target; no business input is replayed. */
export async function activateCuaWindow(args: {
  driver: CuaDriverClient; target: WindowEntry; session: string; signal: AbortSignal;
  stillOwner: () => boolean; trace?: CuaDiagnostics;
  reopenApplication?: () => Promise<void>;
}): Promise<void> {
  const check = () => {
    if (args.signal.aborted) throw new CuaDriverFault("CANCELLED");
    if (!args.stillOwner()) throw new CuaDriverFault("STALE_EPOCH");
  };
  check();
  args.trace?.event("foreground_recovery", "started");
  try {
    const windowId = args.target.windowId <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(args.target.windowId) : args.target.windowId.toString();
    const nativeArgs = {
      session: args.session, pid: args.target.pid, window_id: windowId,
    };
    const verify = async () => {
      const reply = await args.driver.invoke("bring_to_front", nativeArgs, args.signal).catch(error => {
        if (error instanceof CuaPartialActivationFault && error.exactFocus) return null;
        throw error;
      });
      check();
      if (!reply) return;
      const data = structuredOf(reply.data);
      const exact = data.exact_window_effect;
      const contradicted = exact && typeof exact === "object" && "verified" in exact && exact.verified !== true;
      if (contradicted || data.activated !== true || data.pid !== args.target.pid || String(data.window_id) !== String(args.target.windowId))
        throw new CuaDriverFault("ACTIVATION_BLOCKED", "unknown");
    };
    try { await verify(); }
    catch (error) {
      if (!(error instanceof CuaPartialActivationFault)) throw error;
      check();
      await (args.reopenApplication ?? (() => requestCuaAppReopen(args)))();
      check();
      // Reopen can restore visibility. Verify the same window before input.
      await verify();
    }
    args.trace?.event("foreground_recovery", "succeeded");
  } catch (error) {
    args.trace?.event("foreground_recovery", "unconfirmed");
    throw error;
  }
}
