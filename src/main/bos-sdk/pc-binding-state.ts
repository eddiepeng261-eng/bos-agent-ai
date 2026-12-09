import type { BindingSnapshot } from "../../shared/bos-sdk";
import { BindingPhase } from "../../shared/enums/main";
import { z } from "zod";
import { appAuthorizationWire } from "./binding-protocol";

const authorizationList = z.object({
  code: z.literal(0),
  data: z.array(appAuthorizationWire),
});

/** PC has no login gate: derive its binding from the SDK's App-list response. */
export function pcBindingState(
  deviceId: string,
  raw: string,
): { loggedIn: boolean; deviceId: string; pcBindingId?: string } {
  // An initialized, unbound PC returns an empty native string. Other invalid
  // responses must remain errors; they are not evidence of a completed unbind.
  if (raw === "") return { loggedIn: false, deviceId };
  const { data } = authorizationList.parse(JSON.parse(raw));
  if (data.some((row) => !deviceId || row.pc_device_id !== deviceId) ||
      new Set(data.map((row) => row.pc_binding_id)).size > 1) {
    throw new Error("SDK App-list binding identity mismatch");
  }
  return { loggedIn: data.length > 0, deviceId, ...(data[0] ? {pcBindingId: data[0].pc_binding_id} : {}) };
}

function hasLocalProjectIdentity({ phase, pcBindingId }: Pick<BindingSnapshot, "phase" | "pcBindingId">): boolean {
  return !pcBindingId && [
    BindingPhase.Unbound,
    BindingPhase.Creating,
    BindingPhase.Waiting,
    BindingPhase.AwaitingConfirmation,
  ].some(value => value === phase);
}

/** Pairing progress does not revoke the initialized PC's local project scope. */
export function projectBindingState(
  binding: Pick<BindingSnapshot, "phase" | "pcDeviceId" | "pcBindingId">,
): ReturnType<typeof pcBindingState> {
  const { phase, pcDeviceId, pcBindingId } = binding;
  // Consent in flight, sync, recovery and cleanup cannot invent local mode.
  if (!pcDeviceId || (phase !== BindingPhase.Bound && !hasLocalProjectIdentity(binding)))
    throw new Error("SDK Project binding state unavailable");
  return { loggedIn: phase === BindingPhase.Bound, deviceId: pcDeviceId,
    ...(pcBindingId ? { pcBindingId } : {}) };
}

/** Memory keeps the local project identity until the user starts confirmation. */
export function pcMemoryIdentity(binding: Pick<BindingSnapshot, "phase" | "pcDeviceId" | "pcBindingId">): string | null {
  if (binding.phase === BindingPhase.Bound) return pcResourceIdentity(binding);
  return binding.pcDeviceId && hasLocalProjectIdentity(binding)
    ? JSON.stringify(["unbound", binding.pcDeviceId]) : null;
}

/** Resource journals follow the authoritative PC binding lifecycle. */
export function pcResourceIdentity(binding: Pick<BindingSnapshot, "phase" | "pcDeviceId" | "pcBindingId">): string | null {
  if (!binding.pcDeviceId) return null;
  // SDK send_* persists local media without uploading on an explicitly unbound PC.
  // Keep that journal separate from account-bound transfers; never infer this
  // mode from a missing binding ID while initialization/recovery is in progress.
  if (binding.phase === "unbound") return JSON.stringify(["unbound", binding.pcDeviceId]);
  return binding.phase === "bound" && binding.pcBindingId
    ? JSON.stringify([binding.pcDeviceId, binding.pcBindingId]) : null;
}
