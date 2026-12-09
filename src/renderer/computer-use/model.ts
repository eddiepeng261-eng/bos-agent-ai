import { subscribeWithSelector } from "zustand/middleware";
import { createStore } from "zustand/vanilla";
import type { Mutate, StoreApi } from "zustand/vanilla";
import {
  emptyComputerUseSnapshot,
  type ComputerUseSnapshot,
  type ComputerUseProjection,
} from "../../shared/computer-use";

export type ComputerUseStateStore = Pick<
  Mutate<
    StoreApi<ComputerUseProjection>,
    [["zustand/subscribeWithSelector", never]]
  >,
  "getState" | "getInitialState" | "subscribe"
>;

/** Main owns computer-use facts. Renderer keeps one read-only projection. */
export class ComputerUseModel {
  private readonly store = createStore<ComputerUseProjection>()(
    subscribeWithSelector((): ComputerUseProjection => emptyComputerUseSnapshot()),
  );
  readonly stateStore: ComputerUseStateStore = this.store;

  apply(snapshot: ComputerUseSnapshot): void {
    const previous = this.store.getState();
    if (snapshot.revision < previous.revision) return;
    if (snapshot.revision === previous.revision) return;
    const stable = <T,>(oldValue: T, nextValue: T): T =>
      JSON.stringify(oldValue) === JSON.stringify(nextValue) ? oldValue : nextValue;
    const permissions = snapshot.permissions.revision < previous.permissions.revision
      ? previous.permissions : stable(previous.permissions, {
        ...snapshot.permissions, waits: stable(previous.permissions.waits, snapshot.permissions.waits),
      });
    const desktop = stable(previous.desktop, { ...snapshot.desktop,
      capabilities: stable(previous.desktop.capabilities, snapshot.desktop.capabilities),
    });
    this.store.setState({ ...snapshot,
      permissions,
      targets: stable(previous.targets, snapshot.targets),
      desktop,
    }, true);
  }
}
