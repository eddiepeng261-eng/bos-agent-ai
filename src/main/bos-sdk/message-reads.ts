import type { BosSdk } from "./service";
import type { SdkFeedWindowQueue } from "./feed-window-queue";
import type { SdkMessageReadResult } from "../../shared/sdk-message-read";

/** Native read_feed_message resolves positions against its loaded Feed view. */
export class SdkMessageReads {
  constructor(
    private readonly sdk: Pick<BosSdk, "sdkCall" | "feedIds">,
    private readonly windows: SdkFeedWindowQueue,
  ) {}
  read(
    feed: string,
    positions: readonly number[],
    bottom: boolean,
    selected: () => void | Promise<void>,
    current: () => boolean,
  ): Promise<SdkMessageReadResult> {
    return this.windows.run(feed, async () => {
      await selected();
      if (!current()) return "stale";
      const id = this.sdk.feedIds.resolve(feed);
      if (
        positions.length &&
        !(await this.sdk.sdkCall(
          "readFeedMessage",
          id,
          [...new Set(positions)].join(","),
        ))
      )
        throw new Error("SDK read_feed_message returned false");
      if (bottom) {
        if (positions.length) {
          await selected();
          if (!current()) return "positions-read";
        }
        await this.sdk.sdkCall("readToBottom", id);
      }
      return "read";
    });
  }
}
