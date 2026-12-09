import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { join } from "node:path";
import type { UiRequest } from "../shared/agent";
import type { PermissionTier } from "../shared/permissions";
import { BrowserApprovalBridge } from "./computer-use/approval-bridge";
import { BrowserProfiles, browserPartition } from "./computer-use/browser-profiles";
import { GrantStore } from "./computer-use/grants";
import type { BrowserRunIdentity } from "./computer-use/identity";
import { BrowserPageHost } from "./computer-use/page-host";

/** Real Chromium requests, Main grants and page protocol; no model or user data. */
export async function runBrowserConsentSmoke(root: string, tier: PermissionTier): Promise<void> {
  const owner: BrowserRunIdentity = {
    sessionId: randomUUID(), runId: randomUUID(), connectionId: randomUUID(),
    generation: 1, role: "root", mode: "agent", sourceCwd: root, executionCwd: root,
  };
  let posts = 0, allowedOrigin = "";
  const requests: UiRequest[] = [];
  const server = createServer((request, response) => {
    if (request.method === "POST" && request.url === "/api/query") {
      posts++;
      response.end("query-result");
    } else if (request.url === "/account") {
      response.setHeader("content-type", "text/html");
      response.setHeader("cache-control", "no-store");
      response.end(request.headers.cookie?.includes("fixture-login=valid")
        ? "<title>Signed in</title>" : "<title>Scan to sign in</title>");
    } else response.end("<title>Consent fixture</title><input id='draft'>");
  });
  const createBridge = (grants: GrantStore, owner: BrowserRunIdentity) => {
    const bridge = new BrowserApprovalBridge({
      grants,
      current: () => owner,
      permissionTier: async () => tier,
      publish: (identity, request) => {
        requests.push(request);
        const allowed = new URL(request.url!).origin === allowedOrigin;
        queueMicrotask(() => void bridge.respond(
          identity.sessionId, request.id, identity.generation, allowed ? "allow_persist" : "deny",
        ));
      },
      remove: () => {},
    });
    return bridge;
  };
  const createHost = (bridge: BrowserApprovalBridge, profiles: BrowserProfiles, owner: BrowserRunIdentity) => new BrowserPageHost({
    current: () => owner,
    access: (identity, target) => bridge.requestAccess(identity, target, "Controlled fixture"),
    profileId: (sessionId) => profiles.profileId(sessionId),
  });
  const grantsFile = join(root, `browser-consent-${tier}-grants.json`);
  const grants = new GrantStore(grantsFile);
  const profiles = new BrowserProfiles(grants);
  const bridge = createBridge(grants, owner);
  const host = createHost(bridge, profiles, owner);
  try {
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    allowedOrigin = `http://127.0.0.1:${address.port}`;
    if (tier === "readonly") {
      const legacyProfileId = grants.profileId(owner.sessionId);
      const { session } = await import("electron");
      await session.fromPartition(browserPartition(legacyProfileId)).cookies.set({
        url: allowedOrigin, name: "fixture-login", value: "valid", httpOnly: true,
        expirationDate: Math.floor(Date.now() / 1000) + 3600,
      });
    }
    const tab = await host.createTarget(owner, "about:blank");
    await host.attach(owner, tab.tabId);
    for (const [method, params] of [
      ["Page.enable", {}],
      ["Runtime.runIfWaitingForDebugger", {}],
      ["Page.setLifecycleEventsEnabled", { enabled: true }],
      ["Emulation.setFocusEmulationEnabled", { enabled: true }],
      ["Network.setUserAgentOverride", { userAgent: "Bosagent smoke" }],
      ["Emulation.setUserAgentOverride", { userAgent: "Bosagent smoke" }],
      ["Page.addScriptToEvaluateOnNewDocument", { source: "globalThis.bosagentSmokeSetup = true" }],
      ["Runtime.evaluate", { expression: "document.title" }],
    ] as const) await host.sendCdp(owner, tab.tabId, method, params);
    assert.equal(requests.length, 0, "blank-page setup must not create approval cards");

    const page = host.firstPage(owner.sessionId)!;
    const controller = new AbortController();
    const loaded = once(page.view.webContents, "did-finish-load", { signal: controller.signal });
    void loaded.catch(() => {});
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      await host.sendCdp(owner, tab.tabId, "Page.navigate", { url: allowedOrigin });
      await loaded;
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
    const result = await host.sendCdp(owner, tab.tabId, "Runtime.evaluate", {
      expression: `document.querySelector('#draft').value='draft';
        fetch('/api/query',{method:'POST',body:'controlled-query'}).then(r=>r.text())
          .then(body=>({body,setup:globalThis.bosagentSmokeSetup,draft:document.querySelector('#draft').value}))`,
      awaitPromise: true, returnByValue: true,
    }) as { result: { value: unknown } };
    assert.deepEqual(result.result.value, { body: "query-result", setup: true, draft: "draft" });
    assert.equal(posts, 1);
    assert.equal(requests.length, tier === "readonly" ? 1 : 0,
      "website cards must follow the selected permission tier");
    assert.equal(page.view.webContents.getURL(), allowedOrigin + "/");
    if (tier === "readonly") {
      assert.equal(requests[0]?.title, "允许访问网站？");
      await assert.rejects(host.sendCdp(owner, tab.tabId, "Page.navigate", {
        url: "https://denied.invalid/",
      }), /拒绝/);
      assert.equal(requests.length, 2, "a different origin must still request access");

      const other = { ...owner, sessionId: randomUUID(), runId: randomUUID(), connectionId: randomUUID() };
      const reopened = new GrantStore(grantsFile);
      const shared = new BrowserProfiles(reopened);
      const otherBridge = createBridge(reopened, other);
      const otherHost = createHost(otherBridge, shared, other);
      try {
        const account = allowedOrigin + "/account";
        const second = await otherHost.createTarget(other, account);
        const secondPage = otherHost.firstPage(other.sessionId)!.view.webContents;
        assert.equal(second.title, "Signed in");
        assert.equal((await host.createTarget(owner, account)).title, "Signed in");
        assert.equal(requests.length, 2, "saved consent and login must cover both sessions");
        await otherHost.attach(other, second.tabId);
        await assert.rejects(otherHost.sendCdp(other, second.tabId, "Network.getCookies", {}), /不在页面权限范围/);

        host.dispose();
        await shared.forgetSession(owner.sessionId);
        await secondPage.loadURL(account);
        assert.equal(secondPage.getTitle(), "Signed in", "deleting the original session must preserve the shared login");
        assert.equal(requests.length, 2);
        await shared.clear(async () => otherHost.purge(other.sessionId));
        assert.equal((await otherHost.createTarget(other, account)).title, "Scan to sign in");
        assert.equal(requests.length, 2, "clearing login data preserves explicit site consent");
        console.log("BOSAGENT_BROWSER_APPLICATION_CONSENT_OK legacy-login,shared-login,tab-ownership,session-deletion,clear-data");
      } finally {
        otherBridge.dispose();
        otherHost.dispose();
      }
    }
    console.log(`BOSAGENT_BROWSER_CONSENT_OK tier=${tier} setup,evaluate,preload,navigate,POST website-cards=${requests.length}`);
  } finally {
    bridge.dispose();
    host.dispose();
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
}
