import { z } from 'zod';
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const desktopHealthSchema = z.object({ rssBytes: count, heapUsedBytes: count, heapTotalBytes: count,
  externalBytes: count, eventLoopDelayMs: count, rendererWorkingSetKiB: count, childProcesses: count }).strict();
export type DesktopHealth = z.infer<typeof desktopHealthSchema>;
