import type { CuaSystemPermissions } from "../../shared/cua-computer";
import { parseJson, type spawnOnce } from "./cua-driver-io";

/** The daemon reports its own app's grants, not the invoking shell's identity. */
export async function readCuaDriverPermissions(
  run: typeof spawnOnce,
  bin: string,
  signal?: AbortSignal,
): Promise<CuaSystemPermissions | null> {
  try {
    const reply = await run(bin, ["permissions", "status", "--json"], null, 5_000, signal);
    const data = parseJson(reply.stdout);
    if (reply.code !== 0 || !data) return null;
    const flag = (value: unknown): boolean | null => typeof value === "boolean" ? value : null;
    return { accessibility: flag(data.accessibility ?? data.accessibility_granted),
      screenRecording: flag(data.screen_recording ?? data.screenRecording) };
  } catch { return null; }
}
