import { ComputerUseError } from "../../shared/computer-use";
import type { GrantStore } from "./grants";

export const browserPartition = (profileId: string) => `persist:bosagent-omp-cu-${profileId}`;

/** The shared Chromium profile outlives its pages and Work sessions. */
export class BrowserProfiles {
  private clearing?: Promise<void>;
  private readonly purging = new Set<string>();

  constructor(private readonly grants: GrantStore) {}

  profileId(sessionId: string): string {
    if (this.clearing)
      throw new ComputerUseError("CANCELLED", "正在清除内置浏览器数据。");
    return this.grants.applicationProfileId(sessionId, this.purging);
  }

  async clear(prepare: () => Promise<void>): Promise<void> {
    if (this.clearing) return this.clearing;
    const clearing = Promise.resolve().then(async () => {
      await prepare();
      const profileId = this.grants.applicationProfileId(undefined, this.purging);
      await clearPartition(profileId);
    });
    this.clearing = clearing;
    try {
      await clearing;
    } finally {
      this.clearing = undefined;
    }
  }

  async forgetSession(sessionId: string): Promise<void> {
    const profileId = this.grants.peekProfileId(sessionId);
    if (!profileId || profileId === this.grants.peekApplicationProfileId()) {
      this.grants.revokeSession(sessionId);
      return;
    }
    this.purging.add(profileId);
    try {
      await clearPartition(profileId);
      this.grants.revokeSession(sessionId);
    } finally {
      this.purging.delete(profileId);
    }
  }
}

async function clearPartition(profileId: string): Promise<void> {
  const { session } = await import("electron");
  const partition = session.fromPartition(browserPartition(profileId));
  await partition.clearStorageData();
  await partition.clearCache();
}
