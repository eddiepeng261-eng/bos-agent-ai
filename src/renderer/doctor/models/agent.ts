import { createStore, type StoreApi } from 'zustand/vanilla';
import { emptyDoctorAgentTaskProjection, type DoctorAgentTaskProjection } from '../../../shared/doctor-agent';
export interface DoctorAgentProjection extends DoctorAgentTaskProjection { readonly readStatus: 'idle' | 'ready' | 'error' }
export type DoctorAgentStore = Pick<StoreApi<DoctorAgentProjection>, 'getState' | 'getInitialState' | 'subscribe'>;
export class DoctorAgentModel {
  private sequence = 0;
  private readonly store = createStore<DoctorAgentProjection>(() => ({ ...emptyDoctorAgentTaskProjection(), readStatus: 'idle' }));
  readonly stateStore: DoctorAgentStore = this.store;
  apply(projection: DoctorAgentTaskProjection, sequence: number): void {
    const previous = this.store.getState();
    if (projection.generation < previous.generation || (projection.generation === previous.generation && sequence < this.sequence)) return;
    this.sequence = Math.max(sequence, this.sequence);
    const grant = JSON.stringify(previous.grant) === JSON.stringify(projection.grant) ? previous.grant : projection.grant;
    const triageReport = JSON.stringify(previous.triageReport) === JSON.stringify(projection.triageReport) ? previous.triageReport : projection.triageReport;
    const diskUsage = JSON.stringify(previous.diskUsage) === JSON.stringify(projection.diskUsage) ? previous.diskUsage : projection.diskUsage;
    if (previous.taskId === projection.taskId && previous.generation === projection.generation && previous.status === projection.status && previous.error === projection.error && previous.unsupportedReason === projection.unsupportedReason && previous.readStatus === 'ready' && grant === previous.grant && triageReport === previous.triageReport && diskUsage === previous.diskUsage) return;
    this.store.setState({ ...projection, grant, triageReport, diskUsage, readStatus: 'ready' }, true);
  }
  fail(sequence: number): void {
    if (sequence < this.sequence) return;
    this.sequence = sequence;
    if (this.store.getState().readStatus !== 'error') this.store.setState({ readStatus: 'error' });
  }
}
