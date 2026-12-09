import { createStore, type StoreApi } from "zustand/vanilla";
import { emptyAuthSnapshot, type AuthCommand, type AuthSnapshot } from "../../shared/auth-types";

export type AuthStateStore = Pick<StoreApi<AuthSnapshot>, "getState" | "getInitialState" | "subscribe">;

/** Read replies and Main events share one projection; an event invalidates older reads. */
export class AuthModel {
  private readonly store = createStore<AuthSnapshot>()(emptyAuthSnapshot);
  readonly stateStore: AuthStateStore = this.store;
  private generation = 0;
  async read(command: AuthCommand, send: (command: AuthCommand) => Promise<AuthSnapshot>): Promise<AuthSnapshot> {
    // Discovery belongs to the current form, including any public candidates.
    if (command.action === "fetchAvailableModels") return send(command);
    const generation = this.beginRead();
    const snapshot = await send(command);
    this.applyRead(generation, snapshot);
    return snapshot;
  }
  beginRead(): number { return ++this.generation; }
  applyRead(generation: number, snapshot: AuthSnapshot): void {
    if (generation === this.generation) this.store.setState(snapshot, true);
  }
  applySnapshot(snapshot: AuthSnapshot): void {
    this.generation++;
    this.store.setState(snapshot, true);
  }
  dispose(): void { this.generation++; }
}
