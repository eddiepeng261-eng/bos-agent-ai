import type { BrowserWindow, WebContentsView } from "electron";
import type { BrowserPageHost } from "./page-host";
import type { BrowserRunIdentity } from "./identity";
import type { GrantStore } from "./grants";
import { resolveBrowseTarget } from "./policy";

export type BrowserLayout = {
  sessionId: string | null;
  visible: boolean;
  overlay: boolean;
  bounds: Electron.Rectangle | null;
};

export type BrowserViewEntry = {
  identity: BrowserRunIdentity | null;
  manual: BrowserRunIdentity;
  host: BrowserPageHost;
  activeTargetId: string | null;
  phase: "active" | "paused" | "idle";
  waitingLease: boolean;
  error: string | null;
};

export function clampBrowserBounds(
  bounds: Electron.Rectangle,
  size: number[],
): Electron.Rectangle | null {
  const x = Math.max(0, Math.round(bounds.x)),
    y = Math.max(0, Math.round(bounds.y));
  const width = Math.min(Math.round(bounds.width), size[0]! - x),
    height = Math.min(Math.round(bounds.height), size[1]! - y);
  return width >= 40 && height >= 40 ? { x, y, width, height } : null;
}

export function projectBrowserPage(
  sessionId: string,
  entry: BrowserViewEntry,
  grants: GrantStore,
  visible: boolean,
) {
  const targets = entry.host.targets(sessionId).map((target) => {
    let granted = false;
    try {
      const parsed = resolveBrowseTarget(
        target.url,
        entry.manual.executionCwd,
      );
      granted =
        parsed.protocol === "file:" ||
        grants.hasGrant(
          sessionId,
          parsed,
          entry.identity?.runId ?? entry.manual.runId,
        );
    } catch {}
    return { ...target, granted };
  });
  const page = entry.activeTargetId
      ? entry.host.findTarget(sessionId, entry.activeTargetId)
      : entry.host.firstPage(sessionId),
    contents = page?.view.webContents;
  return {
    targets,
    activeTargetId: page?.targetId ?? null,
    url: page?.pendingNavigation?.url ?? (contents ? contents.getURL() || "about:blank" : ""),
    title: (contents?.getTitle() ?? "").slice(0, 300),
    isLoading: !!page?.pendingNavigation || (contents?.isLoading() ?? false),
    canGoBack: contents?.navigationHistory.canGoBack() ?? false,
    canGoForward: contents?.navigationHistory.canGoForward() ?? false,
    takeover: entry.phase === "paused",
    waitingLease: entry.waitingLease,
    visible: !!page && visible,
    isolatedCheckout: entry.manual.sourceCwd !== entry.manual.executionCwd,
    error: entry.error,
  };
}

export class BrowserViews {
  private inputOverlay: WebContentsView | undefined;
  private overlayGeneration = 0;
  private inputOverlayLoading: Promise<void> | undefined;
  private overlayMount: { window: BrowserWindow; targetId: string } | undefined;

  constructor(
    private readonly getWindow: () => BrowserWindow | undefined,
    private readonly isDisposed: () => boolean,
    private readonly resync: () => void,
    private readonly takeover: (sessionId: string) => void,
  ) {}

  sync(
    layout: BrowserLayout,
    entries: ReadonlyMap<string, BrowserViewEntry>,
    permissionDialogVisible: boolean,
  ): void {
    for (const [id, entry] of entries)
      if (
        id !== layout.sessionId ||
        !layout.visible ||
        (layout.overlay || permissionDialogVisible)
      )
        entry.host.unmount();
    const window = this.getWindow(),
      id = layout.sessionId;
    if (
      !window ||
      window.isDestroyed() ||
      !id ||
      !layout.visible ||
      (layout.overlay || permissionDialogVisible) ||
      !layout.bounds
    ) {
      this.hideOverlay();
      return;
    }
    const entry = entries.get(id);
    const page = entry?.activeTargetId
      ? entry.host.findTarget(id, entry.activeTargetId)
      : entry?.host.firstPage(id);
    const bounds = clampBrowserBounds(layout.bounds, window.getContentSize());
    const guard = entry?.phase === "active" && page?.automated;
    if (!guard || !bounds || this.overlayMount?.targetId !== page?.targetId ||
        this.overlayMount?.window !== window)
      this.hideOverlay();
    if (entry && !bounds) entry.host.unmount();
    if (entry && page && bounds) {
      entry.host.mount(window, id, page.targetId, bounds);
      if (guard) {
        if (this.inputOverlay && !this.inputOverlayLoading) {
          this.inputOverlay.setBounds(bounds);
          if (!this.overlayMount) {
            this.overlayMount = { window, targetId: page.targetId };
            window.contentView.addChildView(this.inputOverlay);
            this.inputOverlay.setVisible(true);
            this.inputOverlay.webContents.focus();
          }
        } else if (!this.inputOverlayLoading) {
          const overlayGeneration = this.overlayGeneration;
          this.inputOverlayLoading = (async () => {
            const { WebContentsView } = await import("electron");
            if (
              this.isDisposed() ||
              overlayGeneration !== this.overlayGeneration ||
              window.isDestroyed()
            )
              return;
            this.inputOverlay = new WebContentsView({
              webPreferences: {
                sandbox: true,
                contextIsolation: true,
                nodeIntegration: false,
              },
            });
            // Block user input without painting over the live webpage.
            this.inputOverlay.setBackgroundColor("#00000000");
            await this.inputOverlay.webContents.loadURL("about:blank");
            if (
              this.isDisposed() ||
              overlayGeneration !== this.overlayGeneration ||
              window.isDestroyed()
            )
              return;
            this.inputOverlayLoading = undefined;
            this.resync();
          })();
          void this.inputOverlayLoading.catch(() => {
            if (
              this.isDisposed() ||
              overlayGeneration !== this.overlayGeneration ||
              window.isDestroyed()
            )
              return;
            entry.error = "浏览器输入保护无法启动。";
            this.takeover(id);
          });
        }
      }
    }
  }

  private hideOverlay(): void {
    const mount = this.overlayMount;
    const overlay = this.inputOverlay;
    if (!mount || !overlay) return;
    this.overlayMount = undefined;
    overlay.setVisible(false);
    if (!mount.window.isDestroyed())
      mount.window.contentView.removeChildView(overlay);
  }

  closeWindow(): void {
    this.overlayGeneration++;
    this.hideOverlay();
    const overlay = this.inputOverlay;
    this.inputOverlay = undefined;
    this.inputOverlayLoading = undefined;
    overlay?.webContents?.close({ waitForBeforeUnload: false });
  }

  disposeOverlay(): void {
    this.overlayGeneration++;
    this.hideOverlay();
    this.inputOverlay?.webContents?.close({ waitForBeforeUnload: false });
    this.inputOverlay = undefined;
  }

  waitForOverlay(): Promise<void> | undefined {
    return this.inputOverlayLoading?.catch(() => {});
  }
}
