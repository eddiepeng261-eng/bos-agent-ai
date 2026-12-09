import { randomUUID } from "node:crypto";
import {
  ComputerUseError,
} from "../../shared/computer-use";
import type { UiRequest } from "../../shared/agent";
import { assertBrowserIdentity, type BrowserRunIdentity } from "./identity";
import type { ParsedBrowseUrl } from "./policy";
import type { GrantStore } from "./grants";
import { COMPUTER_USE_AUTH_CHOICES, type PermissionTier } from "../../shared/permissions";
type Pending = {
  identity: BrowserRunIdentity;
  request: UiRequest;
  target: ParsedBrowseUrl;
  key: string;
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: Error) => void;
  unsubscribe: () => void;
};
export class BrowserApprovalBridge {
  private pending = new Map<string, Pending>();
  private denied = new Map<string, { runId: string; origins: Set<string> }>();
  constructor(
    private options: {
      grants: GrantStore;
      current: (sessionId: string) => BrowserRunIdentity | null;
      permissionTier?: (sessionId: string) => Promise<PermissionTier>;
      publish: (identity: BrowserRunIdentity, request: UiRequest) => void;
      remove: (sessionId: string, id: string) => void;
    },
  ) {}
  has(id: string) {
    return this.pending.has(id);
  }
  private assert(identity: BrowserRunIdentity) {
    assertBrowserIdentity(identity, this.options.current(identity.sessionId));
  }
  async requestAccess(
    identity: BrowserRunIdentity,
    target: ParsedBrowseUrl,
    reason: string,
    signal?: AbortSignal,
  ): Promise<void> {
    this.assert(identity);
    if (signal?.aborted)
      throw new ComputerUseError("CANCELLED", "网站授权已取消。");
    const denied = this.denied.get(identity.sessionId);
    if (denied?.runId !== identity.runId) this.denied.delete(identity.sessionId);
    else if (denied.origins.has(target.origin))
      throw new ComputerUseError("ORIGIN_DENIED", "用户已拒绝本次任务访问此网站；不会重复请求授权。");
    if (this.options.permissionTier) {
      let tier: PermissionTier = "readonly";
      try {
        tier = await this.options.permissionTier(identity.sessionId);
      } catch {
        // Unavailable permission state falls back to explicit website consent.
      }
      this.assert(identity);
      if (signal?.aborted)
        throw new ComputerUseError("CANCELLED", "网站授权已取消。");
      if (tier === "ask" || tier === "auto") {
        // Keep the run's scope through revoke/rebuild, then clearRunGrants
        // removes it. Automatic policy never creates a persistent website grant.
        if (!this.options.grants.hasGrant(identity.sessionId, target, identity.runId))
          this.options.grants.grant(identity.sessionId, target, "allow_run", identity.runId);
        return;
      }
    }
    if (
      this.options.grants.hasGrant(identity.sessionId, target, identity.runId)
    )
      return Promise.resolve();
    return this.request(identity, target, reason, signal);
  }
  private key(identity: BrowserRunIdentity, kind: string, origin: string) {
    return `${identity.sessionId}/${identity.runId}/${identity.generation}/${identity.connectionId}/${kind}/${origin}`;
  }
  private request(
    identity: BrowserRunIdentity,
    target: ParsedBrowseUrl,
    reason: string,
    signal?: AbortSignal,
  ): Promise<void> {
    if (signal?.aborted)
      return Promise.reject(
        new ComputerUseError("CANCELLED", "网站授权已取消。"),
      );
    const key = this.key(identity, "website", target.origin);
    const existing = [...this.pending.values()].find(
      (item) => item.key === key,
    );
    if (existing) return existing.promise;
    const id = randomUUID();
    const request: UiRequest = {
      id,
      generation: identity.generation,
      kind: "select",
      title: "允许访问网站？",
      message: `${target.origin}\n${reason}`,
      options: [],
      prefill: "",
      // Website consent has no tool call but remains an approval request.
      approvalPolicy: { reason: reason.slice(0, 1000) },
      choices: COMPUTER_USE_AUTH_CHOICES.map((choice) => ({ ...choice })),
      ...(target.protocol !== "file:" ? { url: target.href } : {}),
    };
    let resolve!: () => void, reject!: (error: Error) => void;
    const promise = new Promise<void>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    void promise.catch(() => {});
    const abort = () =>
      this.finish(id, new ComputerUseError("CANCELLED", "网站授权已取消。"));
    const pending: Pending = {
      identity: { ...identity },
      request,
      target,
      key,
      promise,
      resolve,
      reject,
      unsubscribe: () => signal?.removeEventListener("abort", abort),
    };
    this.pending.set(id, pending);
    signal?.addEventListener("abort", abort, { once: true });
    try {
      this.options.publish(identity, request);
    } catch {
      this.finish(id, new ComputerUseError("CANCELLED", "网站授权已取消。"));
    }
    return promise;
  }
  async respond(
    sessionId: string,
    id: string,
    generation: number,
    value: string | boolean | null,
  ): Promise<void> {
    const pending = this.pending.get(id);
    if (
      !pending ||
      pending.identity.sessionId !== sessionId ||
      pending.identity.generation !== generation
    )
      throw new ComputerUseError("CANCELLED", "网站授权请求已失效。");
    try {
      this.assert(pending.identity);
      if (value === "deny" || value === null) {
        if (value === "deny") {
          if (this.denied.size >= 512) this.denied.delete(this.denied.keys().next().value!);
          const prior = this.denied.get(sessionId);
          const origins = prior?.runId === pending.identity.runId ? prior.origins : new Set<string>();
          origins.add(pending.target.origin);
          this.denied.set(sessionId, { runId: pending.identity.runId, origins });
        }
        this.finish(
          id,
          new ComputerUseError("ORIGIN_DENIED", "用户拒绝浏览器操作。"),
        );
        return;
      }
      if (value !== "allow_run" && value !== "allow_persist")
        throw new ComputerUseError("INVALID_REQUEST", "网站授权回复无效。");
      this.options.grants.grant(
        sessionId,
        pending.target,
        value,
        pending.identity.runId,
      );
      this.assert(pending.identity);
      this.finish(id);
      if (value === "allow_persist")
        this.finishOtherWebsiteRequests(pending.target.origin);
    } catch (error) {
      this.finish(
        id,
        error instanceof ComputerUseError
          ? error
          : new ComputerUseError("UNAUTHORIZED", "网站授权未能保存。"),
      );
      throw error;
    }
  }
  private finishOtherWebsiteRequests(origin: string): void {
    for (const [id, pending] of this.pending) {
      if (pending.target.origin !== origin) continue;
      try {
        this.assert(pending.identity);
      } catch {
        this.finish(id, new ComputerUseError("CANCELLED", "网站授权请求已失效。"));
        continue;
      }
      this.finish(id);
    }
  }
  private finish(id: string, error?: Error) {
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    pending.unsubscribe();
    this.options.remove(pending.identity.sessionId, id);
    error ? pending.reject(error) : pending.resolve();
  }
  cancel(sessionId: string) {
    for (const [id, pending] of this.pending)
      if (pending.identity.sessionId === sessionId)
        this.finish(id, new ComputerUseError("CANCELLED", "网站授权已取消。"));
  }
  dispose() {
    for (const pending of [...this.pending.values()])
      this.cancel(pending.identity.sessionId);
    this.denied.clear();
  }
}
