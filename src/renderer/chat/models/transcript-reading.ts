import { createStore, type StoreApi } from "zustand/vanilla";

type TranscriptReadingState = {
  choices: Readonly<Record<string, boolean>>;
};

export function transcriptReadingKey(owner: string, key: string): string {
  return `${encodeURIComponent(owner)}#${key}`;
}

/** Renderer-only disclosure choices. Runtime facts remain in AgentModel. */
export class TranscriptReadingModel {
  readonly store: StoreApi<TranscriptReadingState>;
  private readonly scopeOwners = new Map<string, string>();

  constructor(initialChoices: Readonly<Record<string, boolean>> = {}) {
    this.store = createStore(() => ({ choices: { ...initialChoices } }));
  }

  /** Child resources retain choices for exactly their root session's lifetime. */
  scope(owner: string, key: string): string {
    const scope = transcriptReadingKey(owner, key);
    this.scopeOwners.set(scope, owner);
    return scope;
  }

  setChoice(owner: string, key: string, open: boolean): void {
    const choiceKey = transcriptReadingKey(owner, key);
    this.store.setState((state) =>
      state.choices[choiceKey] === open
        ? state
        : {
            choices: { ...state.choices, [choiceKey]: open },
          },
    );
  }

  choice(owner: string, key: string): boolean | undefined {
    return this.store.getState().choices[transcriptReadingKey(owner, key)];
  }

  retainOwners(owners: ReadonlySet<string>): void {
    this.store.setState((state) => {
      const choices = Object.fromEntries(
        Object.entries(state.choices).filter(([key]) => {
          const separator = key.indexOf("#");
          if (separator <= 0) return false;
          const owner = decodeURIComponent(key.slice(0, separator));
          const root = this.scopeOwners.get(owner);
          return owners.has(owner) || (root !== undefined && owners.has(root));
        }),
      );
      return Object.keys(choices).length === Object.keys(state.choices).length
        ? state
        : { choices };
    });
    for (const [scope, owner] of this.scopeOwners) {
      if (!owners.has(owner)) this.scopeOwners.delete(scope);
    }
  }
}
