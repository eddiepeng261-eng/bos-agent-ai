import { createStore, type StoreApi } from "zustand/vanilla";
import type { KeepAwakeStatus } from "../../../shared/settings";

export interface KeepAwakeProjection {
  readonly revision: number;
  readonly status: KeepAwakeStatus["status"];
}

export type KeepAwakeStateStore = Pick<
  StoreApi<KeepAwakeProjection>, "getState" | "getInitialState" | "subscribe"
>;

export function createKeepAwakeModel() {
  const store = createStore<KeepAwakeProjection>()(() => ({
    revision: -1,
    status: "unsupported",
  }));
  const stateStore: KeepAwakeStateStore = store;
  return {
    stateStore,
    applySnapshot(snapshot: KeepAwakeStatus) {
      if (snapshot.revision <= store.getState().revision) return;
      store.setState(snapshot);
    },
  };
}
