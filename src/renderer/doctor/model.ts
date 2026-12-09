import { subscribeWithSelector } from "zustand/middleware";
import { createStore } from "zustand/vanilla";
import type { Mutate, StoreApi } from "zustand/vanilla";
import {
  emptyDoctorSnapshot,
  type DoctorCase,
  type DoctorIssue,
  type DoctorSnapshot,
} from "../../shared/doctor";

export type DoctorReadStatus = "idle" | "loading" | "ready" | "unavailable" | "error";

export interface DoctorProjection extends DoctorSnapshot {
  readonly readStatus: DoctorReadStatus;
  readonly readIssue: DoctorIssue | null;
}

export type DoctorStateStore = Pick<
  Mutate<StoreApi<DoctorProjection>, [["zustand/subscribeWithSelector", never]]>,
  "getState" | "getInitialState" | "subscribe"
>;

function sameCase(a: DoctorCase, b: DoctorCase): boolean {
  if (a.id !== b.id || a.revision !== b.revision || a.evidenceId !== b.evidenceId) return false;
  if (a.createdAt !== b.createdAt || a.note !== b.note) return false;
  if (a.target.kind !== b.target.kind) return false;
  if (
    a.target.kind === "session" &&
    b.target.kind === "session" &&
    a.target.sessionId !== b.target.sessionId
  ) {
    return false;
  }
  const eA = a.evidence;
  const eB = b.evidence;
  if (
    eA.appBootId !== eB.appBootId ||
    eA.watermark !== eB.watermark ||
    eA.sessionRef !== eB.sessionRef ||
    eA.buildRef !== eB.buildRef ||
    eA.runtimeRef !== eB.runtimeRef ||
    eA.status !== eB.status
  ) {
    return false;
  }
  if (JSON.stringify(eA.objects) !== JSON.stringify(eB.objects)) return false;
  if (eA.issues.length !== eB.issues.length) return false;
  return eA.issues.every((issue, idx) => issue === eB.issues[idx]);
}

export class DoctorModel {
  private lastAppliedSequence = 0;
  private readonly store = createStore<DoctorProjection>()(
    subscribeWithSelector(
      (): DoctorProjection => ({
        ...emptyDoctorSnapshot(),
        readStatus: "idle",
        readIssue: null,
      }),
    ),
  );
  readonly stateStore: DoctorStateStore = this.store;

  applySnapshot(snapshot: DoctorSnapshot, sequence = 0): void {
    const previous = this.store.getState();
    // Revisions must be monotonic. For equal revisions, sequence guard prevents out-of-order capturing race
    if (snapshot.revision < previous.revision) return;
    if (snapshot.revision === previous.revision && sequence > 0 && sequence < this.lastAppliedSequence) {
      return;
    }
    if (sequence > 0) {
      this.lastAppliedSequence = Math.max(sequence, this.lastAppliedSequence);
    }

    const cases = snapshot.cases.map((entry) => {
      const old = previous.cases.find((item) => item.id === entry.id);
      return old && sameCase(old, entry) ? old : entry;
    });

    const isSameCases =
      cases.length === previous.cases.length &&
      cases.every((c, idx) => c === previous.cases[idx]);

    const isSame =
      previous.revision === snapshot.revision &&
      previous.capturing === snapshot.capturing &&
      previous.currentCaseId === snapshot.currentCaseId &&
      previous.readStatus === "ready" &&
      previous.readIssue === null &&
      isSameCases;

    if (isSame) return;

    this.store.setState(
      {
        revision: snapshot.revision,
        capturing: snapshot.capturing,
        currentCaseId: snapshot.currentCaseId,
        cases: isSameCases ? previous.cases : cases,
        readStatus: "ready",
        readIssue: null,
      },
      true,
    );
  }

  setReadStatus(status: DoctorReadStatus, issue: DoctorIssue | null = null, sequence = 0): void {
    if (sequence > 0 && sequence < this.lastAppliedSequence) return;
    if (sequence > 0) this.lastAppliedSequence = sequence;
    const previous = this.store.getState();
    if (previous.readStatus === status && previous.readIssue === issue) {
      return;
    }
    this.store.setState({
      ...previous,
      readStatus: status,
      readIssue: issue,
    });
  }
}
