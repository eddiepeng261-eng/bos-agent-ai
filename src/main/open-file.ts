import { spawn } from "node:child_process";
import { shell } from "electron";

export type OpenedWith = "cursor" | "code" | "system";

function tryLaunch(bin: string, args: string[]): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(bin, args, {
      detached: true,
      stdio: "ignore",
    });
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    child.once("error", () => finish(false));
    child.once("spawn", () => {
      child.unref();
      finish(true);
    });
  });
}

export async function openWorkspaceFile(absolutePath: string): Promise<OpenedWith> {
  if (await tryLaunch("cursor", [absolutePath])) return "cursor";
  if (await tryLaunch("code", [absolutePath])) return "code";
  const error = await shell.openPath(absolutePath);
  if (error) throw new Error(error);
  return "system";
}
