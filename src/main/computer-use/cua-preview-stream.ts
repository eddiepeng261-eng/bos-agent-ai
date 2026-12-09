/**
 * One-time, short-lived grants for Electron's `getDisplayMedia` handler.
 *
 * The renderer never names a window: `prepare` records the exact native window
 * Main resolved from the live preview entry, and the handler may consume it
 * only from the trusted main frame, once, within the TTL. No Electron import
 * lives here so the whole protocol is testable in plain Node.
 */

import { CUA_STREAM_GRANT_TTL_MS } from "../../shared/cua-ui";

export {
  CUA_STREAM_GRANT_TTL_MS,
  CUA_STREAM_FIRST_FRAME_TIMEOUT_MS,
  CUA_STREAM_TARGET_CHECK_MS,
  CUA_STREAM_MAX_EDGE,
  CUA_STREAM_MAX_FPS,
} from "../../shared/cua-ui";

/** Structural subset of Electron's `Video`/`DesktopCapturerSource`. */
export type CuaStreamSource = { readonly id: string; readonly name: string };

export type CuaStreamRequest = {
  /** Only the application's own main frame may consume a grant. */
  readonly frameTrusted: boolean;
  /** BosAgent never asks for audio; a request that does is refused. */
  readonly audioRequested: boolean;
};

export type CuaStreamHost = {
  /** Passive check of this Electron process, separate from Driver permission. */
  captureAllowed?: () => boolean;
  screenPermission?: () => boolean | null;
  requestScreenPermission?: () => Promise<void>;
  /**
   * Installed once on the trusted window's session. `select` is called with
   * the enumerated window sources and its answer is handed to Chromium.
   */
  install(
    select: (request: CuaStreamRequest, sources: readonly CuaStreamSource[]) => CuaStreamSource | null,
  ): void;
};

export type CuaStreamTarget = {
  readonly sessionId: string;
  readonly previewId: string;
  readonly ownerEpoch: number;
  readonly windowId: bigint;
};

type Grant = CuaStreamTarget & { expiresAt: number };

/**
 * Electron formats a window source id as `window:<native id>:<suffix>`.
 * Titles are never used for matching: a renamed window must not be able to
 * widen a preview to another application.
 */
export function nativeWindowSourceId(sourceId: string): bigint | null {
  const match = /^window:(\d+)(?::\d+)?$/.exec(sourceId);
  if (!match) return null;
  try {
    return BigInt(match[1]);
  } catch {
    return null;
  }
}

/** Exact native-window match, with no title or display fallback. */
export function selectNativeWindow(
  sources: readonly CuaStreamSource[],
  windowId: bigint,
): CuaStreamSource | null {
  return sources.find((source) => nativeWindowSourceId(source.id) === windowId) ?? null;
}

export class CuaPreviewStreamCoordinator {
  private grant: Grant | null = null;

  constructor(
    private readonly options: {
      now?: () => number;
      host?: CuaStreamHost;
      /** Re-checked before and after consumption against live Main facts. */
      validate?: (target: CuaStreamTarget) => boolean;
    } = {},
  ) {
    options.host?.install((request, sources) => this.consume(request, sources));
  }

  hasGrant(previewId?: string): boolean {
    if (!this.grant) return false;
    return previewId === undefined || this.grant.previewId === previewId;
  }

  prepare(target: CuaStreamTarget): boolean {
    const now = this.now();
    if (this.options.validate && !this.options.validate(target)) return false;
    this.grant = { ...target, expiresAt: now + CUA_STREAM_GRANT_TTL_MS };
    return true;
  }

  /**
   * Consumes the single active grant. Any attempt — even one whose source
   * lookup fails — burns it, so a stale request can never be replayed.
   */
  consume(
    request: CuaStreamRequest,
    sources: readonly CuaStreamSource[],
  ): CuaStreamSource | null {
    const grant = this.grant;
    if (!grant) return null;
    this.grant = null;
    const now = this.now();
    if (
      grant.expiresAt <= now ||
      !request.frameTrusted ||
      request.audioRequested ||
      (this.options.validate && !this.options.validate(grant))
    )
      return null;
    return selectNativeWindow(sources, grant.windowId);
  }

  /** finish, dismiss, hide, target switch, ownership loss, disposal. */
  invalidate(previewId?: string): void {
    if (!this.grant) return;
    if (previewId === undefined || this.grant.previewId === previewId) this.grant = null;
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }
}
