import type { SdkPush } from "../../shared/bos-sdk";

/** The only f1 ingress. Feature owners subscribe once for their own lifetime. */
export class SdkPushDispatcher {
  private sequence = 0;
  private readonly subscriptions = new Set<{
    types: ReadonlySet<number> | null;
    listener: (event: SdkPush) => void;
  }>();
  subscribe(
    types: readonly number[] | null,
    listener: (event: SdkPush) => void,
  ): () => void {
    const subscription = { types: types && new Set(types), listener };
    this.subscriptions.add(subscription);
    return () => {
      this.subscriptions.delete(subscription);
    };
  }
  receive(raw: string): void {
    let payload;
    try {
      payload = JSON.parse(raw);
    } catch {
      return;
    }
    if (
      !payload ||
      Array.isArray(payload) ||
      typeof payload !== "object" ||
      !Number.isSafeInteger(payload.type) ||
      payload.type < 0
    )
      return;
    const event: SdkPush = {
      sequence: ++this.sequence,
      type: payload.type,
      payload,
    };
    for (const subscription of [...this.subscriptions]) {
      if (subscription.types && !subscription.types.has(event.type)) continue;
      try {
        subscription.listener(event);
      } catch {
        /* Isolate feature failures at the native ingress. */
      }
    }
  }
}
