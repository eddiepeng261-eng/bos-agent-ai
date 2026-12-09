import { z } from "zod";
export { desktopCapabilityReady } from "../../../scripts/omp-computer-controller.mjs";

/** Validation of OMP status stays independent of browser hosting and UI state. */
export const desktopPreviewStatusSchema = z.object({
  token: z.string().uuid(), runId: z.string().uuid(),
  generation: z.number().int().nonnegative(), capturedAt: z.string().datetime(),
  windowId: z.string().max(400).nullable(),
}).strict();
export const desktopTargetSchema = z.object({
  id: z.string().min(1).max(400), app: z.string().max(200),
  appKey: z.string().min(1).max(200), title: z.string().max(300),
  pid: z.number().int().optional(),
}).strict();

export function desktopCatalog(status: unknown) {
  const windows = status && typeof status === "object" && "windows" in status ? status.windows : [];
  if (!Array.isArray(windows)) return [];
  return windows.flatMap((item) => {
    const parsed = desktopTargetSchema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
}
