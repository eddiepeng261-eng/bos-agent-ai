/** Strictly serializes asynchronous tasks while isolating failures from later tasks. */
export class AsyncSerialQueue {
  private tail: Promise<void> = Promise.resolve();

  run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.tail.then(task);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  drain(): Promise<void> {
    return this.tail;
  }
}

/** Per-key asynchronous serialization queue. */
export class KeyedAsyncSerialQueue<K> {
  private readonly queues = new Map<K, Promise<void>>();

  run<T>(key: K, task: () => Promise<T>): Promise<T> {
    const current = this.queues.get(key) ?? Promise.resolve();
    const result = current.then(task);
    const next = result.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(key, next);
    void next.finally(() => {
      if (this.queues.get(key) === next) this.queues.delete(key);
    });
    return result;
  }

  drain(key: K): Promise<void> {
    return this.queues.get(key) ?? Promise.resolve();
  }

  async drainAll(): Promise<void> {
    await Promise.all(this.queues.values());
  }
}
