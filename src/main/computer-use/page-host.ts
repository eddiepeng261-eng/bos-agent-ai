import { createHash, randomUUID } from "node:crypto";
import type { BrowserWindow, WebContentsView } from "electron";
import {
  ComputerUseError,
  type ComputerUseTargetInfo,
} from "../../shared/computer-use";
import { assertBrowserIdentity, type BrowserRunIdentity } from "./identity";
import { guardBrowserRequests } from "./browser-network";
import { browserPartition } from "./browser-profiles";
import { findOpenBrowserPage, loadManualPage, type ManualNavigation } from "./manual-navigation";
import {
  resolveBrowseTarget,
  type ParsedBrowseUrl,
} from "./policy";

export type TabSnapshot = {
  tabId: number;
  url: string;
  title: string;
  active: boolean;
  discarded: boolean;
  windowId: number;
  pinned: boolean;
  groupId: number;
};
export type BrowserAccess = (
  identity: BrowserRunIdentity,
  target: ParsedBrowseUrl,
) => Promise<void>;
const PAGE_DOMAINS = new Set([
  "Runtime",
  "Page",
  "DOM",
  "DOMSnapshot",
  "Input",
  "Network",
  "Accessibility",
  "CSS",
  "Emulation",
  "Performance",
  "Log",
  "Inspector",
  "Debugger",
  "Security",
  "Audits",
  "Fetch",
]);
const BLOCKED_PAGE_METHODS = new Set([
  "Page.setBypassCSP",
  "Page.setDownloadBehavior",
  "Network.clearBrowserCache",
  "Network.clearBrowserCookies",
  "Network.getAllCookies",
  "Network.getCookies",
  "Network.loadNetworkResource",
  "Network.setBypassServiceWorker",
  "Network.setCookies",
  "Network.setCookie",
  "Network.deleteCookies",
  "Network.setExtraHTTPHeaders",
]);

/** Authority records only pages explicitly registered by this host. Never enumerate Electron targets. */
export class BrowserPageAuthority {
  private pages = new Map<number, { sessionId: string; url: string }>();
  private sessions = new Map<
    string,
    { tabId: number; connectionId: string; url: string }
  >();
  constructor(
    private current: () => BrowserRunIdentity | null,
    private access: BrowserAccess,
  ) {}
  assert(identity: BrowserRunIdentity) {
    assertBrowserIdentity(identity, this.current());
  }
  register(tabId: number, sessionId: string, url: string) {
    if (this.pages.has(tabId)) throw new Error("Duplicate browser page");
    this.pages.set(tabId, { sessionId, url });
  }
  update(tabId: number, url: string) {
    const page = this.pages.get(tabId);
    if (page) page.url = url;
  }
  remove(tabId: number) {
    this.pages.delete(tabId);
    for (const [id, owner] of this.sessions)
      if (owner.tabId === tabId) this.sessions.delete(id);
  }
  clearSessions() {
    this.sessions.clear();
  }
  page(identity: BrowserRunIdentity, tabId: number) {
    this.assert(identity);
    const page = this.pages.get(tabId);
    if (!page || page.sessionId !== identity.sessionId)
      throw new ComputerUseError("TARGET_CLOSED", "页面不属于当前会话。");
    return page;
  }
  ownedTabs(identity: BrowserRunIdentity) {
    this.assert(identity);
    return [...this.pages]
      .filter(([, page]) => page.sessionId === identity.sessionId)
      .map(([tabId, page]) => ({ tabId, url: page.url }));
  }
  async learnSession(
    identity: BrowserRunIdentity,
    tabId: number,
    sessionId: string,
    url: string,
    type: string,
  ) {
    this.page(identity, tabId);
    if (
      !["iframe", "worker", "service_worker"].includes(type) ||
      !sessionId ||
      !url
    )
      throw new ComputerUseError("ORIGIN_DENIED", "子页面不属于已授权来源。");
    await this.access(
      identity,
      resolveBrowseTarget(url, identity.executionCwd),
    );
    this.page(identity, tabId);
    this.sessions.set(sessionId, {
      tabId,
      connectionId: identity.connectionId,
      url,
    });
  }
  forgetSession(sessionId: string) {
    this.sessions.delete(sessionId);
  }
  async authorize(
    identity: BrowserRunIdentity,
    tabId: number,
    method: string,
    params: Record<string, unknown>,
    cdpSessionId?: string,
  ): Promise<void> {
    const page = this.page(identity, tabId),
      capturedUrl = page.url;
    let operationUrl = page.url;
    if (cdpSessionId) {
      const owner = this.sessions.get(cdpSessionId);
      if (
        !owner ||
        owner.tabId !== tabId ||
        owner.connectionId !== identity.connectionId
      )
        throw new ComputerUseError("ORIGIN_DENIED", "未知浏览器子会话。");
      operationUrl = owner.url;
    }
    // Page automation is covered by the website grant. Protocol names cannot
    // distinguish ordinary browser work from consequential business actions.
    if (
      !PAGE_DOMAINS.has(method.split(".")[0]!) ||
      BLOCKED_PAGE_METHODS.has(method)
    )
      throw new ComputerUseError(
        "MODE_DENIED",
        "浏览器协议操作不在页面权限范围内。",
      );
    if (capturedUrl !== "about:blank")
      await this.access(
        identity,
        resolveBrowseTarget(capturedUrl, identity.executionCwd),
      );
    if (operationUrl !== capturedUrl)
      await this.access(
        identity,
        resolveBrowseTarget(operationUrl, identity.executionCwd),
      );
    if (method === "Page.navigate") {
      if (typeof params.url !== "string")
        throw new ComputerUseError("INVALID_REQUEST", "导航地址无效。");
      await this.access(
        identity,
        resolveBrowseTarget(params.url, identity.executionCwd),
      );
    }
    if (this.page(identity, tabId).url !== capturedUrl)
      throw new ComputerUseError(
        "CANCELLED",
        "页面已改变，旧浏览器操作已取消。",
      );
  }
}

/** Page-realm script that can outlive debugger detach. Helper callFunctionOn is excluded. */
export function installsAgentScript(
  method: string,
  params: Record<string, unknown>,
): boolean {
  // The locked Puppeteer utility bootstrap is a pure isolated-world helper.
  // Match the whole expression, never a model-supplied sourceURL or substring.
  if (method === "Runtime.evaluate" && typeof params.expression === "string" &&
      params.expression.length < 200_000 &&
      createHash("sha256").update(params.expression).digest("hex") ===
        "768c51019fe4b8ce0f3d51c18ad7ac5285bcc65f21ff64daf110f754a93a5770")
    return false;
  if (method === "Runtime.addBinding" &&
      params.executionContextName === "__puppeteer_utility_world__25.3.0" &&
      (params.name === "puppeteer___ariaQuerySelector" ||
       params.name === "puppeteer___ariaQuerySelectorAll")) return false;
  if (
    method === "Page.addScriptToEvaluateOnNewDocument" &&
    params.source === "//# sourceURL=pptr:internal"
  )
    return false;
  return (
    method === "Runtime.evaluate" ||
    method === "Runtime.compileScript" ||
    method === "Runtime.runScript" ||
    method === "Runtime.addBinding" ||
    method === "Page.setDocumentContent" ||
    method === "Page.addScriptToEvaluateOnNewDocument" ||
    method === "Debugger.setScriptSource" ||
    method === "DOM.setOuterHTML"
  );
}

/** Failure to revoke persistent page code invalidates only this owned page. */
export async function revokePagePreloads(
  ids: string[],
  remove: (id: string) => Promise<unknown>,
  detach: () => void,
  close: () => void,
  timeoutMs = 2000,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.all(ids.map(remove)),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(Error("Browser preload cleanup timed out")),
          timeoutMs,
        );
      }),
    ]);
    detach();
  } catch {
    close();
  } finally {
    if (timer) clearTimeout(timer);
  }
}
type HostedPage = ManualNavigation & {
  tabId: number;
  targetId: string;
  sessionId: string;
  view: WebContentsView;
  attached: boolean;
  automated: boolean;
  loadingForAgent: boolean;
  agentScript: boolean;
  documentMethod: string;
  unsafeHistory: boolean;
  closed: boolean;
  messageListener?: (...args: any[]) => void;
  preloads: Set<string>;
  cleanup?: Promise<void>;
};
type HostEvent =
  | { t: "tabCreated" | "tabUpdated"; tab: TabSnapshot }
  | { t: "tabRemoved"; tabId: number }
  | {
      t: "cdpEvent";
      tabId: number;
      method: string;
      params: Record<string, unknown>;
      sessionId?: string;
    }
  | { t: "detached"; tabId: number; reason: string; relayInitiated?: boolean };
export interface PageHostOptions {
  current: () => BrowserRunIdentity | null;
  manual?: () => BrowserRunIdentity | null;
  access: BrowserAccess;
  profileId: (sessionId: string) => string;
  controlAccess?: (identity: BrowserRunIdentity) => Promise<void>;
  onChange?: () => void;
}
export class BrowserPageHost {
  readonly authority: BrowserPageAuthority;
  private pages = new Map<number, HostedPage>();
  private nextTab = 1;
  private listeners = new Set<(event: HostEvent) => void>();
  private mounted: { window: BrowserWindow; page: HostedPage } | null = null;
  constructor(private options: PageHostOptions) {
    this.authority = new BrowserPageAuthority(
      options.current,
      options.access,
    );
  }
  subscribe(listener: (event: HostEvent) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private emit(event: HostEvent) {
    for (const listener of this.listeners) listener(event);
    if (event.t !== "cdpEvent") this.options.onChange?.();
  }
  private snapshot(page: HostedPage): TabSnapshot {
    const contents = page.view.webContents;
    return {
      tabId: page.tabId,
      url: contents.getURL() || "about:blank",
      title: contents.getTitle().slice(0, 300),
      active: this.mounted?.page === page,
      discarded: false,
      windowId: 1,
      pinned: false,
      groupId: -1,
    };
  }
  tabs(identity: BrowserRunIdentity): TabSnapshot[] {
    return this.authority
      .ownedTabs(identity)
      .map((tab) => this.snapshot(this.pages.get(tab.tabId)!));
  }
  targets(sessionId: string): ComputerUseTargetInfo[] {
    return [...this.pages.values()]
      .filter((page) => page.sessionId === sessionId && !page.closed)
      .map((page) => {
        const tab = this.snapshot(page);
        return {
          targetId: page.targetId,
          url: tab.url,
          title: tab.title,
          origin: tab.url === "about:blank" ? "" : new URL(tab.url).origin,
          granted: tab.url !== "about:blank",
        };
      });
  }
  findTarget(sessionId: string, targetId: string) {
    return [...this.pages.values()].find(
      (page) =>
        page.sessionId === sessionId &&
        page.targetId === targetId &&
        !page.closed,
    );
  }
  targetForTab(identity: BrowserRunIdentity, tabId: number) {
    return this.owned(identity, tabId).targetId;
  }
  firstPage(sessionId: string) {
    return [...this.pages.values()].find(
      (page) => page.sessionId === sessionId && !page.closed,
    );
  }
  private owned(identity: BrowserRunIdentity, tabId: number) {
    this.authority.page(identity, tabId);
    const page = this.pages.get(tabId);
    if (!page || page.closed)
      throw new ComputerUseError("TARGET_CLOSED", "页面已关闭。");
    return page;
  }
  async createTarget(
    identity: BrowserRunIdentity,
    url: string,
    signal?: AbortSignal,
    history?: Electron.RestoreOptions,
    activateManual?: (targetId: string) => void,
  ): Promise<TabSnapshot> {
    const assertCurrent = () => {
      if (!activateManual) this.authority.assert(identity);
      else if (this.options.manual?.()?.sessionId !== identity.sessionId)
        throw new ComputerUseError("CANCELLED", "浏览器会话已结束。");
    };
    assertCurrent();
    if (signal?.aborted)
      throw new ComputerUseError("CANCELLED", "浏览器请求已取消。");
    const target =
      url === "about:blank"
        ? null
        : resolveBrowseTarget(url, identity.executionCwd);
    if (target && !activateManual) await this.options.access(identity, target);
    const { WebContentsView } = await import("electron");
    assertCurrent();
    if (activateManual && target) {
      const openPage = findOpenBrowserPage(this.pages.values(), identity.sessionId, target.href);
      if (openPage) {
        activateManual(openPage.targetId);
        return this.snapshot(openPage);
      }
    }
    if (this.targets(identity.sessionId).length >= 32)
      throw new ComputerUseError("ARTIFACT_LIMIT", "浏览器页面数量已达上限。");
    const view = new WebContentsView({
      webPreferences: {
        partition: browserPartition(this.options.profileId(identity.sessionId)),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
        javascript: true,
        images: true,
      },
    });
    const page: HostedPage = {
      tabId: this.nextTab++,
      targetId: randomUUID(),
      sessionId: identity.sessionId,
      view,
      attached: false,
      automated: false,
      loadingForAgent: !activateManual,
      agentScript: false,
      documentMethod: "GET",
      unsafeHistory: false,
      closed: false,
      preloads: new Set(),
    };
    this.pages.set(page.tabId, page);
    this.authority.register(page.tabId, page.sessionId, "about:blank");
    const contents = view.webContents;
    guardBrowserRequests(contents, (details, callback) => {
      const manual = page.automated || page.loadingForAgent ? undefined : this.options.manual;
      const captured = manual ? manual() : this.options.current();
      if (page.closed || !captured || captured.sessionId !== page.sessionId) {
        callback({ cancel: true });
        return;
      }
      const isDocument = details.resourceType === "mainFrame" || details.resourceType === "subFrame";
      if (details.resourceType === "mainFrame") {
        page.documentMethod = details.method;
        if (details.method !== "GET") page.unsafeHistory = true;
      }
      if (manual) {
        try {
          // Follow manual redirects without granting Agent access.
          if (details.url !== "about:blank" && isDocument)
            resolveBrowseTarget(details.url, captured.executionCwd);
          callback({ cancel: false });
        } catch {
          callback({ cancel: true });
        }
        return;
      }
      void (async () => {
        try {
          this.authority.assert(captured);
          // Only documents require website access. Ordinary page resources
          // load without granting the Agent access to another site.
          if (details.url !== "about:blank" && isDocument)
            await this.options.access(captured, resolveBrowseTarget(details.url, captured.executionCwd));
          this.authority.assert(captured);
          callback({ cancel: page.closed });
        } catch {
          callback({ cancel: true });
        }
      })();
    });
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    const update = () => {
      if (page.closed) return;
      this.authority.update(page.tabId, contents.getURL() || "about:blank");
      this.emit({ t: "tabUpdated", tab: this.snapshot(page) });
    };
    contents.on("did-start-loading", update);
    contents.on("did-stop-loading", update);
    contents.on("did-navigate", update);
    contents.on("did-navigate-in-page", update);
    contents.on("page-title-updated", update);
    contents.on("will-frame-navigate", (event) => {
      const current = this.options.current();
      if (!current || current.sessionId !== page.sessionId)
        event.preventDefault();
    });
    contents.on("destroyed", () => {
      if (page.closed) return;
      page.closed = true;
      this.pages.delete(page.tabId);
      this.authority.remove(page.tabId);
      this.emit({ t: "tabRemoved", tabId: page.tabId });
    });
    activateManual?.(page.targetId);
    if (activateManual && target) page.pendingNavigation = { url: target.href };
    this.emit({ t: "tabCreated", tab: this.snapshot(page) });
    const cancel = () => this.closePage(page);
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      if (signal?.aborted)
        throw new ComputerUseError("CANCELLED", "浏览器请求已取消。");
      if (activateManual) {
        if (page.pendingNavigation)
          await loadManualPage(page, page.pendingNavigation, this.options.onChange);
      } else if (history) await contents.navigationHistory.restore(history);
      else await contents.loadURL(target?.href ?? "about:blank");
      assertCurrent();
      if (signal?.aborted) throw new Error("cancelled");
      return this.snapshot(page);
    } catch (error) {
      if (!activateManual) this.closePage(page);
      throw error;
    } finally {
      page.loadingForAgent = false;
      signal?.removeEventListener("abort", cancel);
    }
  }
  async attach(identity: BrowserRunIdentity, tabId: number) {
    await this.options.controlAccess?.(identity);
    const page = this.owned(identity, tabId);
    if (page.attached) return;
    await page.cleanup;
    this.owned(identity, tabId);
    const captured = { ...identity },
      debuggerApi = page.view.webContents.debugger;
    page.messageListener = (_event, method, params, sessionId) => {
      void (async () => {
        if (!page.attached) return;
        try {
          this.authority.assert(captured);
          if (method === "Target.attachedToTarget")
            await this.authority.learnSession(
              captured,
              page.tabId,
              params.sessionId,
              params.targetInfo?.url,
              params.targetInfo?.type,
            );
          if (method === "Target.detachedFromTarget")
            this.authority.forgetSession(params.sessionId);
          this.emit({
            t: "cdpEvent",
            tabId: page.tabId,
            method,
            params,
            ...(sessionId ? { sessionId } : {}),
          });
        } catch {
          this.detachPage(page);
        }
      })();
    };
    debuggerApi.on("message", page.messageListener);
    debuggerApi.once("detach", () => {
      page.attached = false;
      if (page.messageListener)
        debuggerApi.removeListener("message", page.messageListener);
      page.messageListener = undefined;
      if (page.preloads.size) this.closePage(page);
      this.emit({
        t: "detached",
        tabId: page.tabId,
        reason: "debugger detached",
      });
    });
    try {
      if (!debuggerApi.isAttached()) debuggerApi.attach("1.3");
      page.attached = true;
      page.automated = true;
      this.options.onChange?.();
    } catch (error) {
      debuggerApi.removeListener("message", page.messageListener);
      page.messageListener = undefined;
      throw error;
    }
  }
  private detachPage(page: HostedPage) {
    if (!page.attached) return;
    page.attached = false;
    const debuggerApi = page.view.webContents.debugger;
    if (page.messageListener)
      debuggerApi.removeListener("message", page.messageListener);
    page.messageListener = undefined;
    if (!debuggerApi.isAttached()) return;
    // Revoke sends immediately, remove persistent preloads before detaching.
    const ids = [...page.preloads];
    page.preloads.clear();
    page.cleanup = revokePagePreloads(
      ids,
      (identifier) =>
        debuggerApi.sendCommand("Page.removeScriptToEvaluateOnNewDocument", {
          identifier,
        }),
      () => {
        if (debuggerApi.isAttached()) debuggerApi.detach();
      },
      () => this.closePage(page),
    );
  }
  async detach(identity: BrowserRunIdentity, tabId: number) {
    this.detachPage(this.owned(identity, tabId));
  }
  detachAll(sessionId: string) {
    for (const page of this.pages.values())
      if (page.sessionId === sessionId) this.detachPage(page);
    this.authority.clearSessions();
  }
  async sendCdp(
    identity: BrowserRunIdentity,
    tabId: number,
    method: string,
    params: Record<string, unknown> = {},
    cdpSessionId?: string,
    signal?: AbortSignal,
  ): Promise<unknown> {
    await this.authority.authorize(
      identity,
      tabId,
      method,
      params,
      cdpSessionId,
    );
    if (signal?.aborted)
      throw new ComputerUseError("CANCELLED", "浏览器请求已取消。");
    const page = this.owned(identity, tabId);
    if (!page.attached)
      throw new ComputerUseError("DEBUGGER_UNAVAILABLE", "浏览器控制已断开。");
    if (installsAgentScript(method, params)) page.agentScript = true;

    const result = await page.view.webContents.debugger.sendCommand(
      method,
      params,
      cdpSessionId,
    );
    if (
      method === "Page.addScriptToEvaluateOnNewDocument" &&
      typeof (result as any)?.identifier === "string"
    ) {
      const identifier = (result as any).identifier;
      try {
        this.authority.assert(identity);
        if (!page.attached) throw Error("revoked");
        page.preloads.add(identifier);
      } catch {
        await revokePagePreloads(
          [identifier],
          (id) =>
            page.view.webContents.debugger.sendCommand(
              "Page.removeScriptToEvaluateOnNewDocument",
              { identifier: id },
            ),
          () => {},
          () => this.closePage(page),
        );
        throw new ComputerUseError("CANCELLED", "浏览器请求已撤销。");
      }
    }
    if (
      method === "Page.removeScriptToEvaluateOnNewDocument" &&
      typeof params.identifier === "string"
    )
      page.preloads.delete(params.identifier);
    this.authority.assert(identity);
    if (signal?.aborted)
      throw new ComputerUseError("CANCELLED", "浏览器请求已取消。");
    return result;
  }
  async removeTarget(identity: BrowserRunIdentity, tabId: number) {
    this.closePage(this.owned(identity, tabId));
  }
  private closePage(page: HostedPage) {
    if (page.closed) return;
    if (this.mounted?.page === page) this.unmount();
    page.closed = true;
    this.authority.remove(page.tabId);
    this.pages.delete(page.tabId);
    page.view.webContents.close({ waitForBeforeUnload: false });
    this.emit({ t: "tabRemoved", tabId: page.tabId });
  }
  closeTarget(sessionId: string, targetId: string) {
    const page = this.findTarget(sessionId, targetId);
    if (!page) throw new ComputerUseError("TARGET_CLOSED", "页面已关闭。");
    this.closePage(page);
  }
  /**
   * Stop agent input. Pages that only received bounded helper calls stay open.
   * Pages that installed agent script are destroyed; only verified GET documents can be rebuilt.
   */
  revokeAutomation(
    sessionId: string,
    restore = true,
    signal?: AbortSignal,
  ): Promise<void> {
    const documents: Array<{
      url: string;
      method: string;
      entries: Electron.NavigationEntry[];
      index: number;
    }> = [];
    const retain: HostedPage[] = [];
    for (const page of [...this.pages.values()]) {
      if (page.sessionId !== sessionId || !page.automated || page.closed)
        continue;
      if (page.agentScript) {
        documents.push({
          url: page.view.webContents.getURL(),
          method: page.documentMethod,
          entries: page.unsafeHistory
            ? []
            : page.view.webContents.navigationHistory.getAllEntries(),
          index: page.view.webContents.navigationHistory.getActiveIndex(),
        });
        this.closePage(page);
      } else retain.push(page);
    }
    for (const page of retain) {
      this.detachPage(page);
      page.automated = false;
    }
    const retained = Promise.all(
      retain.map((page) => page.cleanup ?? Promise.resolve()),
    ).then(() => undefined);
    if (!restore || !documents.length) return retained;
    const identity = this.options.current();
    if (!identity) return retained;
    const restorationSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(2000)])
      : AbortSignal.timeout(2000);
    return (async () => {
      await retained;
      for (const document of documents) {
        if (document.method !== "GET") continue;
        this.authority.assert(identity);
        await this.createTarget(
          identity,
          document.url || "about:blank",
          restorationSignal,
          document.entries.length > 1
            ? { entries: document.entries, index: document.index }
            : undefined,
        );
      }
    })();
  }
  purge(sessionId: string) {
    for (const page of [...this.pages.values()])
      if (page.sessionId === sessionId) this.closePage(page);
  }
  mount(
    window: BrowserWindow,
    sessionId: string,
    targetId: string,
    bounds: Electron.Rectangle,
  ) {
    const page = this.findTarget(sessionId, targetId);
    if (!page) return;
    if (this.mounted?.page === page && this.mounted.window === window) {
      const previous = page.view.getBounds();
      if (previous.x !== bounds.x || previous.y !== bounds.y ||
          previous.width !== bounds.width || previous.height !== bounds.height)
        page.view.setBounds(bounds);
      return;
    }
    this.unmount();
    window.contentView.addChildView(page.view);
    page.view.setBounds(bounds);
    page.view.setVisible(true);
    this.mounted = { window, page };
  }
  unmount() {
    if (!this.mounted) return;
    this.mounted.page.view.setVisible(false);
    if (!this.mounted.window.isDestroyed())
      this.mounted.window.contentView.removeChildView(this.mounted.page.view);
    this.mounted = null;
  }
  dispose() {
    this.unmount();
    for (const page of [...this.pages.values()]) this.closePage(page);
    this.listeners.clear();
  }
}
