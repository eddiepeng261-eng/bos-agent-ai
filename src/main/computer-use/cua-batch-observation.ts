import { CUA_LIMITS } from "../../shared/cua-computer";
import { structuredOf } from "./cua-catalog";
import type { DriverReply } from "./cua-driver";

type Run = (bin: string, args: string[], input: string | null, timeout: number, signal?: AbortSignal) => Promise<{ code: number; stdout: string }>;

export async function supportsBatchObservation(run: Run, bin: string, timeout: number, signal?: AbortSignal): Promise<boolean> {
  try {
    const version = await run(bin, ["--version"], null, timeout, signal);
    const match = /^cua-driver\s+(\d+)\.(\d+)\.(\d+)/i.exec(version.stdout.trim());
    return version.code === 0 && !!match && (Number(match[1]) > 0 || Number(match[2]) >= 44);
  } catch { return false; }
}

export function batchWindowObservation(reply: DriverReply | undefined, target: { pid: number; windowId: bigint | number | string }) {
  if (!reply) return null;
  const batch = structuredOf(reply.data);
  const wrapped = batch.observation;
  const observation = wrapped && typeof wrapped === "object" && !Array.isArray(wrapped) ? wrapped as Record<string, unknown> : undefined;
  const state = observation?.state && typeof observation.state === "object" && !Array.isArray(observation.state) ? observation.state as Record<string, unknown> : undefined;
  const base64 = batch.screenshot_png_b64;
  if (observation?.ok !== true || observation.tool !== "get_window_state" || !state ||
      state.pid !== target.pid || String(state.window_id) !== String(target.windowId) || state.screenshot_frame_valid !== true ||
      typeof base64 !== "string" || !base64.length || base64.length > Math.ceil(CUA_LIMITS.imageBytes * 4 / 3) + 4 ||
      batch.screenshot_mime_type !== "image/png") return null;
  return { data: state, image: { base64, mimeType: "image/png" as const } };
}
