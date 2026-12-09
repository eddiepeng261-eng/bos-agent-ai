import { bootRecordSchema, incidentSchema, type DesktopEvidenceFile } from '../../shared/desktop-evidence.js';

interface DirectoryEntry {
  name: string;
  paths: string[];
  sourcePath: string;
  bootId: string | null;
  incidentId?: string;
  openedAt: number | null;
  observedAt?: number;
  reason: string;
  label: string;
}
const reasons: Record<string, string> = {
  unsealed_boot: '未正常结束', renderer_gone: '渲染进程退出',
  renderer_unresponsive: '窗口无响应', main_exception: '主进程异常',
};
function category(path: string): [string, string] {
  if (path.startsWith('sdk/')) return ['bos-sdk', path.slice(4)];
  if (path.startsWith('omp/')) return ['runtime', path.slice(4)];
  if (path === 'events.jsonl') return ['events', path];
  if (path.endsWith('.json')) return ['context', path];
  return ['logs', path];
}

/** Assemble by log source; storage identities and crash recovery stay independent of ZIP layout. */
export function desktopBundleLayout(files: readonly DesktopEvidenceFile[], timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone, currentBootId?: string) {
  const formatter = new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  const stamp = (at: number | null | undefined) => {
    if (at == null || !Number.isFinite(new Date(at).getTime())) return null;
    const parts = Object.fromEntries(formatter.formatToParts(at).map(part => [part.type, part.value]));
    if (!/^[0-9]{4}$/.test(parts.year)) return null;
    return `${parts.year}-${parts.month}-${parts.day}_${parts.hour}-${parts.minute}-${parts.second}`;
  };
  const json = (path: string): unknown => {
    try { return JSON.parse(Buffer.from(files.find(file => file.path === `desktop/${path}`)!.data).toString('utf8')); }
    catch { return undefined; }
  };
  const roots = new Set(files.flatMap(file => {
    const match = /^desktop\/(?:(boots|incidents)\/([A-Za-z0-9_-]{1,64})\/|(unassigned\/logs)\/)/.exec(file.path);
    return match ? [match[3] ?? `${match[1]}/${match[2]}`] : [];
  }));
  const directories: DirectoryEntry[] = [];
  const used = new Set<string>();
  for (const sourcePath of roots) {
    const [kind, id] = sourcePath.split('/');
    const incident = kind === 'incidents' ? incidentSchema.safeParse(json(`${sourcePath}/manifest.json`)) : undefined;
    const boot = bootRecordSchema.safeParse(json(`${sourcePath}/${kind === 'incidents' ? 'evidence/' : ''}boot.json`));
    const bootId = kind === 'unassigned' ? null : incident?.success ? incident.data.bootId : id;
    // Previously imported materials have no reliable startup identity or startup timestamp.
    const unassigned = bootId === null || bootId.startsWith('legacy-');
    const candidateTime = !unassigned && boot.success && boot.data.bootId === bootId ? boot.data.openedAt : null;
    const openedAt = stamp(candidateTime) === null ? null : candidateTime;
    const historicalBoot = kind === 'boots' && currentBootId !== undefined && bootId !== currentBootId;
    const reason = unassigned ? 'unassigned_logs' : kind === 'boots' ? (historicalBoot ? 'historical_boot' : 'current_boot') : incident?.success ? incident.data.reason : 'unknown';
    const label = unassigned ? '未关联启动' : kind === 'boots' ? (historicalBoot ? '历史现场' : '当前启动') : reasons[reason] ?? '历史现场';
    const shortId = kind === 'unassigned' ? 'unassigned' : id.replace(/^legacy-/, '');
    let length = Math.min(8, shortId.length);
    const prefix = `${stamp(openedAt) ?? '启动时间未知'}_${label}_`;
    let name = prefix + (kind === 'unassigned' ? shortId : shortId.slice(0, length));
    while (used.has(name) && length < shortId.length) name = prefix + shortId.slice(0, ++length);
    for (let serial = 2; used.has(name); serial++) name = prefix + `${shortId.slice(0, 48)}_${serial}`;
    used.add(name);
    directories.push({ name, paths: [], sourcePath, bootId, ...(kind === 'incidents' ? { incidentId: id } : {}), openedAt,
      ...(incident?.success && !unassigned ? { observedAt: incident.data.observedAt } : {}), reason, label });
  }
  const rename = (path: string) => {
    const directory = directories.find(item => path.startsWith(`${item.sourcePath}/`));
    if (!directory) return path;
    let filename = path.slice(directory.sourcePath.length + 1);
    if (filename.startsWith('evidence/')) filename = filename.slice(9);
    const [kind, name] = category(filename);
    return `${kind}/${directory.name}/${name}`;
  };
  const exported = files.map(file => ({ ...file, path: `desktop/${rename(file.path.slice('desktop/'.length))}` }));
  for (const entry of directories) {
    entry.paths = [...new Set(files.filter(file => file.path.startsWith(`desktop/${entry.sourcePath}/`))
      .map(file => rename(file.path.slice(8)).split('/').slice(0, 2).join('/')))];
  }
  const date = (at: number | null | undefined) => stamp(at)?.replace('_', ' ').replace(/(\d{2})-(\d{2})-(\d{2})$/, '$1:$2:$3') ?? '未知';
  const rows = directories.map(item => `| ${item.name} | ${date(item.openedAt)} | ${item.label} | ${date(item.observedAt)} |`);
  const guide = [
    '# 日志说明', '', `所有时间使用时区：${timeZone}。按日志来源分类，同一组目录名对应同一次启动或同一批未关联日志。`, '',
    '| 分类目录 | 内容 |', '| --- | --- |',
    '| logs/ | PC 启动日志、业务日志、Main/Renderer 控制台与应用侧 SDK 调用记录 |',
    '| bos-sdk/ | SDK 原生日志 |', '| runtime/ | OMP 进程标准错误采样 |',
    '| events/ | 历史启动的结构化事件 |',
    '| context/ | 启动信息、异常现场清单、SDK 采样范围等元数据 |', '',
    '| 日志组 | 应用启动时间 | 内容／保存原因 | 异常发现／恢复发现时间 |',
    '| --- | --- | --- | --- |', ...rows, '',
    '- 日期取原启动记录，不使用组包时间代替启动时间。编号用于区分同秒启动，完整身份与路径映射见 index.json。',
    '- 未正常结束只表示缺少正常结束标记，不能单凭它确定发生了崩溃。',
    '- 未关联启动表示来源没有可靠的启动信息，不代表发生了异常；组包时读取已有目录的日志也归入这一类。',
    '- 启动时间未知表示没有可靠时间，不能从导入或保存时间推算启动时间。', '',
    '| 文件 | 内容 |', '| --- | --- |',
    '| desktop-startup.log | PC 启动检查点及耗时 |', '| desktop.log | PC 业务代码追加的日志 |',
    '| main-console.log / renderer-console.log | 主进程／界面控制台的有界采样 |',
    '| sdk-calls.log | 应用侧 SDK 调用记录 |', '| app.log、sdk.log | SDK 原生日志采样 |',
    '| boot.json | 启动 ID、启动时间、版本及正常结束状态 |',
    '| manifest.json（context 内） | 原存储现场的原因、时间、文件清单与缺失项 |',
    '| sdk-capture.json | SDK 归档大小与截断情况；最终导出结果另见 index.json |', '',
    '缺失、截断与省略情况以 index.json 和整包 manifest.json 为准；文件不存在不代表没有发生故障。',
    '包根目录的 logs/app.log 和 logs/sdk.log 是组包时读取的 SDK 日志。各文件的采集结果见 logs/sdk-log-capture.json。',
    '采集结果标记 format 为 native-logg 时，使用支持 LOGG 的 SDK 日志解码器读取。历史 SDK 样本的格式标记见 index.json。', '',
  ].join('\n');
  return { timeZone, directories, rename, guide, files: exported };
}
