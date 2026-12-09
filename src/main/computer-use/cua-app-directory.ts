import { CUA_LIMITS, type CuaResult, type CuaValue, type CuaWindowItem } from "../../shared/cua-computer";
import { cuaErrorMessage, type CuaDriverClient } from "./cua-driver";
import { parseApps, parseWindows, safePid, structuredOf, type AppEntry, type WindowEntry } from "./cua-catalog";

/** Owns only discovered application and window identities, never desktop authority. */
export class CuaAppDirectory {
  readonly apps = new Map<string, AppEntry>();
  readonly windows = new Map<string, WindowEntry>();
  constructor(private readonly driver: CuaDriverClient) {}

  private invalid(): CuaResult {
    return { ok: false, error: { code: "INVALID_REQUEST", message: cuaErrorMessage("INVALID_REQUEST"), retryable: false, outcome: "not_executed" } };
  }

  private items(entries: WindowEntry[], appRef?: string): CuaWindowItem[] {
    return entries.map((entry) => ({ targetRef: entry.targetRef, appRef: appRef ?? entry.appRef, title: entry.title || entry.appName,
      ...(entry.onScreen !== undefined ? { onScreen: entry.onScreen } : {}),
      ...(entry.onCurrentSpace !== undefined ? { onCurrentSpace: entry.onCurrentSpace } : {}) }));
  }

  async listApps(signal: AbortSignal): Promise<CuaValue> {
    const reply = await this.driver.invoke("list_apps", {}, signal);
    const parsed = parseApps(reply.data, CUA_LIMITS.catalogItems);
    for (const item of parsed.items) this.apps.set(item.appRef, item);
    return { kind: "apps", items: parsed.items.map(({ appRef, name, running }) => ({ appRef, name, running })), truncated: parsed.truncated };
  }

  private async resolveApp(appRef: string, signal: AbortSignal): Promise<AppEntry | undefined> {
    const known = this.apps.get(appRef);
    if (known) return known;
    const window = [...this.windows.values()].find(item => item.appRef === appRef);
    if (!window) return undefined;
    // Resolve the discovered process through the real app directory. Localized
    // window names and another app with the same name are not launch identities.
    const directory = await this.listApps(signal);
    const matches = directory.kind === "apps" ? directory.items.map(item => this.apps.get(item.appRef)!)
      .filter(app => app.pid === window.pid) : [];
    if (matches.length !== 1) return undefined;
    const app = matches[0]!;
    this.apps.set(appRef, app);
    return app;
  }

  async listWindows(appRef: string | undefined, signal: AbortSignal, observeApp?: string): Promise<CuaValue | CuaResult> {
    let app = appRef ? await this.resolveApp(appRef, signal) : undefined;
    if (appRef && !app) return this.invalid();
    if (appRef && app && !app.pid) {
      await this.listApps(signal);
      app = this.apps.get(appRef);
      if (!app?.pid) return { kind: "windows", items: [], truncated: false };
    }
    const reply = await this.driver.invoke("list_windows", { on_screen_only: false, ...(app?.pid ? { pid: app.pid } : {}) }, signal);
    const parsed = parseWindows(reply.data, CUA_LIMITS.catalogItems);
    const items = app?.pid ? parsed.items.filter((item) => item.pid === app!.pid) : parsed.items;
    for (const item of items) this.windows.set(item.targetRef, item);
    const matching = observeApp ? items.filter(item => item.appName.toLowerCase() === observeApp.toLowerCase()) : items;
    return { kind: "windows", items: this.items(matching, appRef), truncated: parsed.truncated };
  }

  async openApp(appRef: string, session: string, signal: AbortSignal): Promise<CuaValue | CuaResult> {
    const app = await this.resolveApp(appRef, signal);
    if (!app) return this.invalid();
    const args: Record<string, unknown> = { session, creates_new_application_instance: false };
    if (app.bundleId) args.bundle_id = app.bundleId;
    else args.name = app.launchPath || app.name;
    const launched = await this.driver.invoke("launch_app", args, signal);
    // Only this launch result can bind the requested app to its current PID.
    // A previously observed PID may belong to a different process now.
    const pid = safePid(structuredOf(launched.data).pid);
    if (!pid) return { kind: "opened", appRef, targets: [], launchState: "requested" };
    const fromLaunch = parseWindows(launched.data, CUA_LIMITS.catalogItems).items.filter((item) => item.pid === pid);
    const listed = fromLaunch.length ? fromLaunch : parseWindows((await this.driver.invoke("list_windows", { pid }, signal)).data, CUA_LIMITS.catalogItems).items.filter((item) => item.pid === pid);
    for (const item of listed) this.windows.set(item.targetRef, item);
    this.apps.set(appRef, { ...app, pid, running: true });
    return { kind: "opened", appRef, targets: this.items(listed, appRef), launchState: listed.length ? "window_ready" : "requested" };
  }
}
