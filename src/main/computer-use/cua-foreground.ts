import type { CuaComputerParams, CuaResult, CuaValue } from "../../shared/cua-computer";
import type { DesktopCallContext } from "./cua-desktop-service";
import type { DesktopOwner } from "./desktop-host";
import { CuaDriverFault } from "./cua-driver-errors";
import { failure } from "./cua-result";

export function requestsForeground(input: CuaComputerParams): input is Extract<CuaComputerParams, { action: "act" | "act_sequence" }> & { delivery: "foreground" } {
  return (input.action === "act" || input.action === "act_sequence") && input.delivery === "foreground";
}

type Recovery = "available" | "attempted" | "blocked";

/** Main owns consent and the recovery limit for each window in the active control segment. */
export class CuaForegroundAccess {
  private grants = new Map<string, { epoch: number; targets: Map<string, Recovery> }>();
  private targets(owner: DesktopOwner) {
    const grant = this.grants.get(owner.sessionId);
    return grant?.epoch === owner.epoch ? grant.targets : undefined;
  }

  allowed(owner: DesktopOwner, targetRef: string): boolean {
    return this.targets(owner)?.has(targetRef) === true;
  }

  annotate(owner: DesktopOwner, value: CuaValue | CuaResult): CuaValue | CuaResult {
    if ("kind" in value && value.kind === "observation" && this.targets(owner)?.get(value.targetRef) === "blocked")
      return { ...value, inputBlocked: true };
    return value;
  }

  inputRefusal(owner: DesktopOwner, input: CuaComputerParams) {
    if (input.action !== "act" && input.action !== "act_sequence") return;
    const recovery = this.targets(owner)?.get(input.targetRef);
    if (recovery === "blocked")
      return failure("ACTIVATION_BLOCKED", "not_executed", "Main could not verify focus for this exact window. Input to it is blocked for this control segment. Inspect other candidates read-only. No input was sent.");
    if (requestsForeground(input) && !recovery)
      return failure("UNAUTHORIZED", "not_executed", "Foreground delivery needs Main's approval for this run and window; no input was sent.");
  }

  approve(ctx: DesktopCallContext, owner: DesktopOwner | null, targetRef: string): void {
    if (!owner || ctx.runId !== owner.runId || ctx.generation !== owner.generation ||
        ctx.processGeneration !== owner.processGeneration || ctx.actorKey !== owner.actorKey)
      throw new CuaDriverFault("STALE_EPOCH");
    const targets = this.targets(owner) ?? new Map<string, Recovery>();
    if (!targets.has(targetRef)) targets.set(targetRef, "available");
    this.grants.set(owner.sessionId, { epoch: owner.epoch, targets });
  }

  async recover(owner: DesktopOwner, targetRef: string, activate: () => Promise<void>, prepare?: boolean): Promise<boolean> {
    const targets = this.targets(owner);
    const recovery = targets?.get(targetRef);
    if (!targets || !recovery) throw new CuaDriverFault("UNAUTHORIZED");
    if (prepare && recovery === "attempted") return false;
    if (recovery !== "available") {
      targets.set(targetRef, "blocked");
      throw new CuaDriverFault("ACTIVATION_BLOCKED");
    }
    targets.set(targetRef, "attempted");
    try { await activate(); return true; }
    catch (error) {
      targets.set(targetRef, "blocked");
      throw error;
    }
  }

  clear(sessionId: string): void { this.grants.delete(sessionId); }
}
