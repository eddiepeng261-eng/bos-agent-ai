import { createStore, type StoreApi } from 'zustand/vanilla';
import { emptyDoctorWorkflowSnapshot, type DoctorWorkflowSnapshot } from '../../../shared/doctor-workflow';

export interface DoctorWorkflowProjection extends DoctorWorkflowSnapshot {
  readonly readStatus: 'idle' | 'ready' | 'error';
}
export type DoctorWorkflowStore = Pick<StoreApi<DoctorWorkflowProjection>, 'getState' | 'getInitialState' | 'subscribe'>;
export class DoctorWorkflowModel {
  private sequence = 0;
  private readonly store = createStore<DoctorWorkflowProjection>(() => ({ ...emptyDoctorWorkflowSnapshot(), readStatus: 'idle' }));
  readonly stateStore: DoctorWorkflowStore = this.store;
  apply(snapshot: DoctorWorkflowSnapshot, sequence: number): void {
    const previous = this.store.getState();
    if (snapshot.revision < previous.revision || (snapshot.revision === previous.revision && sequence < this.sequence)) return;
    this.sequence = Math.max(sequence, this.sequence);
    if (previous.revision === snapshot.revision && previous.readStatus === 'ready') return;
    const preview = JSON.stringify(previous.preview) === JSON.stringify(snapshot.preview) ? previous.preview : snapshot.preview;
    const attachments = JSON.stringify(previous.attachments) === JSON.stringify(snapshot.attachments) ? previous.attachments : snapshot.attachments;
    this.store.setState({ ...snapshot, preview, attachments, readStatus: 'ready' }, true);
  }
  fail(sequence: number): void {
    if (sequence < this.sequence) return;
    this.sequence = sequence;
    if (this.store.getState().readStatus !== 'error') this.store.setState({ readStatus: 'error' });
  }
}
