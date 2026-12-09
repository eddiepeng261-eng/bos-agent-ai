import { createHash, randomUUID } from 'node:crypto';
import { doctorCaseSchema, type DoctorCase } from '../../shared/doctor.js';

export interface IncidentCaseInput {
  readonly id: string;
  readonly bootId: string;
  readonly observedAt: number;
  readonly build: string;
  readonly reason: string;
}
export function incidentCaseId(id: string): string {
  const hex = createHash('sha256').update(`desktop-incident:${id}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
export function createIncidentCase(input: IncidentCaseInput, id: string, revision: number): DoctorCase {
  const descriptions: Record<string, string> = {
    renderer_gone: '检测到 Renderer 进程退出，已保留故障现场。',
    renderer_unresponsive: '检测到窗口无响应，已保留现场；尚不能确认进程崩溃。',
    main_exception: '检测到 Main 未处理异常，已保留现场。',
    unsealed_boot: '上一轮运行未正常结束，已保留现场；退出原因尚未确认。',
  };
  return doctorCaseSchema.parse({ id, revision, evidenceId: randomUUID(), createdAt: input.observedAt,
    target: { kind: 'application' }, note: descriptions[input.reason] ?? descriptions.unsealed_boot,
    evidence: { appBootId: input.bootId, watermark: null, sessionRef: null, buildRef: input.build,
      runtimeRef: null, status: 'partial', issues: ['unsealed'] } });
}
