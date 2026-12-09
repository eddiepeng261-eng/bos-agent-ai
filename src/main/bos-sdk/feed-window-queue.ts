/** Serialize operations that mutate the SDK's current message window per Feed. */
export class SdkFeedWindowQueue {
  private readonly pending = new Map<string, Promise<unknown>>();
  constructor(private readonly resolve: (feed: string) => string) {}

  run<T>(feed: string, task: () => Promise<T>): Promise<T> {
    return this.runMany([feed], task);
  }

  runMany<T>(feeds: readonly string[], task: () => Promise<T>): Promise<T> {
    const keys = [...new Set(feeds.map(this.resolve))];
    if (!keys.length) return task();
    const deps: Promise<unknown>[] = [];
    for (const key of keys) {
      for (const [id, pending] of this.pending)
        if (this.resolve(id) === key) deps.push(pending);
    }
    const operation = (deps.length ? Promise.allSettled(deps) : Promise.resolve()).then(task);
    for (const key of keys) this.pending.set(key, operation);
    void operation.finally(() => {
      for (const key of keys)
        if (this.pending.get(key) === operation) this.pending.delete(key);
    }).catch(() => undefined);
    return operation;
  }
}
