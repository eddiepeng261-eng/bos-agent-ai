import { z } from "zod";
import { readOptionalTextAsync, writeAtomicFileAsync } from "../../infrastructure/atomic-file.js";
import type { SdkPushDispatcher } from "./push";
import { SdkCallbackType } from "../../shared/enums/sdk";

const id = z.string().regex(/^[1-9]\d{0,63}$/);
const replacement = z.object({ local_feed_id: id, feed_id: id });
const document = z
  .object({
    version: z.literal(1),
    replacements: z.array(replacement).max(50000),
  })
  .strict();

/** Durable projection of explicit SDK identity events; never infers ownership or writes SDK data. */
export class SdkFeedIdentities {
  private readonly aliases = new Map<string, string>();
  private pending: Promise<void> = Promise.resolve();
  private writing = false;
  private revision = 0;
  private savedRevision = 0;
  private failure?: unknown;
  private readonly unsubscribe: () => void;
  generation = 0;

  constructor(
    private readonly path: string,
    pushes: SdkPushDispatcher,
    private readonly onFailure?: () => void,
  ) {
    this.unsubscribe = pushes.subscribe(
      [SdkCallbackType.ReplaceLocalFeed, SdkCallbackType.PcUnbound],
      ({ type, payload }) => {
        try {
          if (type === SdkCallbackType.PcUnbound) {
            this.aliases.clear();
            this.generation++;
          } else {
            const value = replacement.parse(payload);
            if (!this.add(value.local_feed_id, value.feed_id)) return;
          }
          this.revision++;
          this.save();
        } catch (error) {
          this.fail(error);
        }
      },
    );
  }

  private fail(error: unknown): void {
    this.failure = error;
    try {
      this.onFailure?.();
    } catch {
      /* Observers cannot change SDK identity handling. */
    }
  }

  private save(): void {
    if (this.writing) return;
    this.writing = true;
    this.pending = (async () => {
      while (this.savedRevision !== this.revision) {
        const revision = this.revision;
        const contents = JSON.stringify({
          version: 1,
          replacements: [...this.aliases].map(([local_feed_id, feed_id]) => ({
            local_feed_id,
            feed_id,
          })),
        });
        await writeAtomicFileAsync(this.path, contents);
        this.savedRevision = revision;
      }
    })();
    void this.pending.then(
      () => {
        this.writing = false;
        if (this.savedRevision !== this.revision) this.save();
      },
      (error) => {
        this.writing = false;
        this.fail(error);
      },
    );
  }

  async load(): Promise<void> {
    const text = await readOptionalTextAsync(this.path);
    if (text === undefined) return;
    for (const value of document.parse(JSON.parse(text)).replacements)
      this.add(value.local_feed_id, value.feed_id);
  }

  resolve = (feedId: string): string => {
    if (this.failure) throw this.failure;
    const seen = new Set<string>();
    while (this.aliases.has(feedId)) {
      if (seen.has(feedId)) throw new Error("SDK Feed identity cycle");
      seen.add(feedId);
      feedId = this.aliases.get(feedId)!;
    }
    return feedId;
  };

  private add(local: string, remote: string): boolean {
    const source = this.resolve(local),
      target = this.resolve(remote);
    if (source === target) {
      if (local !== remote && target === local)
        throw new Error("SDK Feed identity cycle");
      return false;
    }
    if (source !== local) throw new Error("Conflicting SDK Feed identity");
    if (this.aliases.size >= 50000)
      throw new Error("SDK Feed identity limit reached");
    this.aliases.set(local, remote);
    return true;
  }

  async flush(): Promise<void> {
    let pending: Promise<void>;
    do {
      pending = this.pending;
      await pending;
    } while (pending !== this.pending);
    if (this.failure) throw this.failure;
  }

  async dispose(): Promise<void> {
    this.unsubscribe();
    await this.flush();
  }
}
