import { z } from 'zod';

const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const timestamp = z.number().int().nonnegative().safe();
const sourcePath = /^(?:boot\.json|sdk-capture\.json|events\.jsonl|(?:desktop(?:-startup)?|main-console|renderer-console|sdk-calls)\.log(?:\.[12])?|omp\/stderr\.log(?:\.[12])?)$/;
const sdkLogName = /^(?:app|sdk)\.log(?:[._-][A-Za-z0-9._-]{1,64})?$/;
export const isDesktopSdkLogName = (name: string): boolean => sdkLogName.test(name);
export const isDesktopSourcePath = (path: string): boolean =>
  path.startsWith('sdk/') ? isDesktopSdkLogName(path.slice(4)) : sourcePath.test(path);
export const bootRecordSchema = z.object({ version: z.literal(1), bootId: id, build: z.string().min(1).max(64),
  platform: z.string().max(32), arch: z.string().max(32), openedAt: timestamp,
  state: z.enum(['unsealed', 'sealed']), closedAt: timestamp.optional() }).strict();
export const capturedFileSchema = z.object({ path: z.string().refine(isDesktopSourcePath), sourceBytes: timestamp,
  bytes: timestamp, sha256: z.string().regex(/^[a-f0-9]{64}$/), truncated: z.boolean(), changed: z.boolean() }).strict();
export const uploadReceiptSchema = z.object({ status: z.enum(['uploading', 'reported', 'failed', 'unknown']),
  evidenceId: z.string().uuid(), sha256: z.string().regex(/^[a-f0-9]{64}$/), at: timestamp.optional() }).strict();
export const incidentSchema = z.object({ version: z.literal(1), id, bootId: id,
  reason: z.enum(['unsealed_boot', 'renderer_gone', 'renderer_unresponsive', 'main_exception']), observedAt: timestamp,
  from: timestamp, to: timestamp, detail: z.string().regex(/^[a-zA-Z0-9_:.-]{1,128}$/).optional(),
  caseId: z.string().uuid().optional(), upload: uploadReceiptSchema.optional(),
  capture: z.enum(['pending', 'complete', 'partial']), files: z.array(capturedFileSchema).max(48),
  issues: z.array(z.string().regex(/^[a-z_]{1,64}$/)).max(32) }).strict();
export type BootRecord = z.infer<typeof bootRecordSchema>;
export type Incident = z.infer<typeof incidentSchema>;
export type UploadReceipt = z.infer<typeof uploadReceiptSchema>;
export interface DesktopEvidenceSources {
  readonly root: string;
  readonly logsDirectory?: string;
  readonly bootId: string;
  readonly currentBootId?: string;
  readonly incidentIds: readonly string[];
  readonly omittedIncidents: number;
}
export interface DesktopEvidenceFile { readonly path: string; readonly data: Uint8Array }
export const DESKTOP_LOG_FILE_BYTES = 8 * 1024 * 1024;
export const DESKTOP_BUNDLE_BYTES = 32 * 1024 * 1024;
export const DESKTOP_BUNDLE_FILES = 128;
export function isDesktopBundlePath(path: string): boolean {
  if (path === 'desktop/index.json' || path === 'desktop/日志说明.md' || path === 'desktop/启动与现场说明.md') return true;
  const classified = /^desktop\/(logs|bos-sdk|runtime|omp|events|context)\/([^/]{1,160})\/([^/]+)$/.exec(path);
  if (classified) {
    const [, category, group, name] = classified;
    if (!/^(?:[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{2}-[0-9]{2}-[0-9]{2}|启动时间未知)_(?:当前启动|未正常结束|渲染进程退出|窗口无响应|主进程异常|历史现场|未关联启动)_[A-Za-z0-9_-]{1,64}$/.test(group)) return false;
    if (category === 'logs') return /^(?:desktop(?:-startup)?|main-console|renderer-console|sdk-calls)\.log(?:\.[12])?$/.test(name);
    if (category === 'context') return /^(?:boot|manifest|sdk-capture)\.json$/.test(name);
    return category === 'events' ? name === 'events.jsonl' :
      isDesktopSourcePath(`${category === 'bos-sdk' ? 'sdk' : 'omp'}/${name}`);
  }
  // Keep archived diagnostic bundles readable.
  const match = /^desktop\/(boots|incidents)\/([^/]{1,160})\/(.+)$/.exec(path);
  if (!match) return false;
  const readable = /^(?:(?:[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{2}-[0-9]{2}-[0-9]{2}|启动时间未知)_(?:当前启动|未正常结束|渲染进程退出|窗口无响应|主进程异常|历史现场)|legacy_旧版日志导入)_[A-Za-z0-9_-]{1,64}$/;
  if (!id.safeParse(match[2]).success && !readable.test(match[2])) return false;
  return match[1] === 'boots' ? isDesktopSourcePath(match[3]) :
    match[3] === 'manifest.json' || (match[3].startsWith('evidence/') && isDesktopSourcePath(match[3].slice(9)));
}
