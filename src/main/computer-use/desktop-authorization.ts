import { join } from "node:path";
import { z } from "zod";
import {
  readOptionalText,
  writeAtomicFile,
} from "../../infrastructure/atomic-file";
import {
  decideComputerCall,
} from "../../../scripts/omp-computer-transport.mjs";

const legacyFileSchema = z
  .object({
    version: z.literal(1),
    desktopEnabled: z.boolean(),
    grants: z
      .array(
        z
          .object({
            appKey: z.string().min(1).max(200),
            appName: z.string().min(1).max(200),
            grantedAt: z.string().max(40),
          })
          .strict(),
      )
      .max(100),
  })
  .strict();
const fileSchema = z.object({
  version: z.literal(2),
  authorization: z.enum(["unasked", "allowed", "disabled"]),
}).strict();

export type DesktopAuthorization = z.infer<typeof fileSchema>["authorization"];

export type CatalogWindow = {
  id: string;
  app: string;
  appKey: string;
  title: string;
};

export function loadDesktopAuthorization(path: string): {
  authorization: DesktopAuthorization;
  error: string | null;
} {
  const text = readOptionalText(path);
  if (!text) return { authorization: "unasked", error: null };
  try {
    const value: unknown = JSON.parse(text);
    const parsed = fileSchema.safeParse(value);
    if (parsed.success) return { authorization: parsed.data.authorization, error: null };
    const legacy = legacyFileSchema.parse(value);
    // A former default-on toggle was not informed global consent. Old
    // per-app grants cannot be widened to cover every application.
    return { authorization: legacy.desktopEnabled ? "unasked" : "disabled", error: null };
  } catch {
    return { authorization: "disabled", error: "桌面授权记录无法读取，电脑控制已关闭。" };
  }
}

export function saveDesktopAuthorization(path: string, authorization: DesktopAuthorization): void {
  const body = fileSchema.parse({
    version: 2,
    authorization,
  });
  try { writeAtomicFile(path, JSON.stringify(body)); }
  catch {
    const message = authorization === "allowed"
      ? "无法保存 Computer Use 授权，电脑控制尚未开启。请重试。"
      : "电脑控制已关闭，但无法保存关闭状态。请重试。";
    throw new Error(message);
  }
}

export function classifyDesktopCall(
  authorization: DesktopAuthorization,
  acceptedPlatform: boolean,
  params: unknown,
  catalog: CatalogWindow[],
): { kind: "allow" | "authorization" | "reject"; appKey: string | null; appName: string | null; message: string } {
  if (!acceptedPlatform)
    return { kind: "reject", appKey: null, appName: null, message: "当前平台不支持 Computer Use 桌面控制。" };
  if (authorization === "unasked")
    return { kind: "authorization", appKey: null, appName: null, message: "允许 Computer Use 查看屏幕并操作桌面应用。此授权会保存，可随时在设置中关闭。" };
  if (authorization === "disabled")
    return { kind: "reject", appKey: null, appName: null, message: "Computer Use 已关闭，请在设置中开启后重试。" };
  const decision = decideComputerCall(params, {
    enabled: true,
    authorization,
    authorized: true,
    observeAllowed: true,
    inputAllowed: true,
    foregroundAllowed: true,
    windows: catalog,
  });
  if (decision.ok) return { kind: "allow", appKey: decision.appKey ?? null, appName: decision.app ?? null, message: "" };
  return { kind: "reject", appKey: decision.appKey ?? null, appName: decision.app ?? null, message: decision.message };
}

export function desktopAccessPath(root: string): string {
  return join(root, "computer-use-desktop.json");
}
