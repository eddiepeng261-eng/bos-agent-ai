import { DiagnosticsError, isDiagnosticsId } from '../../shared/diagnostics';

export interface StoredBoot {
  id: string; opened_at: number; sealed: number; watermark: number;
  purged_through: number; revision: number; cleared: number;
}
export interface StoredEvent {
  seq: number; encoded: string; bytes: number; observed_at: number; session: string | null; name: string;
}
export function assertStoredRecord(value: unknown): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new DiagnosticsError('corrupt');
}
export function assertStoredBoot(value: unknown): asserts value is StoredBoot {
  assertStoredRecord(value);
  if (!isDiagnosticsId(value.id) || ![0, 1].includes(Number(value.sealed)) ||
    ![0, 1].includes(Number(value.cleared)) || typeof value.sealed !== 'number' || typeof value.cleared !== 'number') throw new DiagnosticsError('corrupt');
  for (const key of ['opened_at', 'watermark', 'purged_through', 'revision']) {
    if (typeof value[key] !== 'number' || !Number.isSafeInteger(value[key]) || Number(value[key]) < 0) throw new DiagnosticsError('corrupt');
  }
  if (Number(value.purged_through) > Number(value.watermark)) throw new DiagnosticsError('corrupt');
}
export function assertStoredEvent(value: unknown): asserts value is StoredEvent {
  assertStoredRecord(value);
  for (const key of ['seq', 'bytes', 'observed_at']) {
    if (typeof value[key] !== 'number' || !Number.isSafeInteger(value[key]) || Number(value[key]) < (key === 'observed_at' ? 0 : 1)) throw new DiagnosticsError('corrupt');
  }
  if (typeof value.encoded !== 'string' || typeof value.name !== 'string' ||
    (value.session !== null && !isDiagnosticsId(value.session))) throw new DiagnosticsError('corrupt');
}
export function assertUuidRow(value: unknown): asserts value is { value: string } {
  assertStoredRecord(value);
  if (typeof value.value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value.value)) throw new DiagnosticsError('corrupt');
}
