import {
  runOriginalBrowserUiSmoke,
  closeBrowserUiSmoke,
} from "./browser-ui-smoke-test";
import { BrowserService } from "./computer-use/service";
import { app, BrowserWindow, WebContentsView } from "electron";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile, readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { BrowserPageHost } from "./computer-use/page-host";
import { BrowserRelayPeer } from "./computer-use/relay-peer";
import { checkBrowserRunRetention } from "./browser-retention-smoke";
import { runBrowserConsentSmoke } from "./browser-consent-smoke-test";
import { BrowserRelayProcess } from "./omp/browser-relay-process";
import { resolveOmpRuntimeResources } from "./omp/runtime-resolver";
import type { BrowserRunIdentity } from "./computer-use/identity";

async function checkInputOverlay(window: BrowserWindow, root: string, url: string) {
  const pageUrl = new URL(url).href;
  const identity: BrowserRunIdentity = {
    sessionId: randomUUID(), runId: randomUUID(), connectionId: randomUUID(),
    generation: 1, role: "root", mode: "agent", sourceCwd: root, executionCwd: root,
  };
  const service = new BrowserService({
    root: join(root, "input-overlay"),
    runtime: await resolveOmpRuntimeResources(resolve("build")),
    getWindow: () => window,
    ownedSession: async () => ({ sourceCwd: root, executionCwd: root }),
    isRunActive: () => true,
    permissionTier: async () => "auto",
    nativeContext: async () => {}, publish: () => {},
    publishApproval: () => {}, removeApproval: () => {},
    openExternal: async () => {}, openPath: async () => {},
  });
  const layout = {
    action: "layout" as const, sessionId: identity.sessionId,
    visible: true, overlay: false,
    bounds: { x: 0, y: 0, width: 320, height: 200 },
  };
  try {
    await service.executeUi({ action: "navigate", sessionId: identity.sessionId, url: pageUrl });
    await service.executeUi(layout);
    const page = window.contentView.children.at(-1);
    if (!(page instanceof WebContentsView) || page.webContents.getURL() !== pageUrl)
      throw Error("Input overlay fixture page did not mount");
    await service.beginRun(identity);
    await service.executeUi(layout);
    if (window.contentView.children.at(-1) !== page)
      throw Error("A run with no browser calls blocked manual page input");
    const host = (service as unknown as { entries: Map<string, { host: BrowserPageHost }> })
      .entries.get(identity.sessionId)!.host;
    await host.attach(identity, host.tabs(identity)[0]!.tabId);
    // Wait for the real asynchronously created input guard to mount and paint.
    let overlay: WebContentsView | undefined;
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const top = window.contentView.children.at(-1);
      if (top instanceof WebContentsView && top !== page &&
          top.getVisible() && top.webContents.getURL() === "about:blank" &&
          !top.webContents.isLoading()) {
        overlay = top;
        break;
      }
      await new Promise((done) => setTimeout(done, 20));
    }
    if (!overlay) throw Error("Active browser input guard did not mount");
    await overlay.webContents.executeJavaScript(
      "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))",
    );
    const image = await overlay.webContents.capturePage();
    if (image.isEmpty()) throw Error("Input guard capture was empty");
    const pixels = image.toBitmap();
    for (let offset = 3; offset < pixels.length; offset += 4)
      if (pixels[offset] !== 0)
        throw Error("Active browser input guard obscures the loaded webpage");
    if (!overlay.webContents.isFocused())
      throw Error("Transparent input guard did not retain keyboard focus");
    if ((await page.webContents.executeJavaScript("document.querySelector('#native').textContent")) !== "Native browser fixture")
      throw Error("Loaded webpage content disappeared beneath input guard");
    await service.executeUi({ action: "takeover", sessionId: identity.sessionId });
    if (window.contentView.children.includes(overlay) || !page.getVisible())
      throw Error("Takeover did not remove the input guard and retain the webpage");
    console.log("BOSAGENT_BROWSER_INPUT_OVERLAY_OK transparent-pixels,input-focus,takeover");
  } finally {
    await service.dispose();
  }
}

export async function runBrowserSmoke(
  window: BrowserWindow,
  options: { root: string; service: BrowserService; shutdown(): Promise<void> },
): Promise<void> {
  window.show();
  app.focus({ steal: true });
  window.focus();
  let foreignUrl = "";
  let status = 1;
  const fixture = createServer((request, response) => {
    if (request.url === "/redirect") {
      response.writeHead(302, { Location: foreignUrl });
      response.end();
      return;
    }
    if (request.url === "/download") {
      response.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": "attachment; filename=denied.bin",
      });
      response.end("controlled-fixture");
      return;
    }
    response.setHeader("Content-Type", "text/html");
    response.end(
      `<title>Owned OMP page</title><h1 id="native">Native browser fixture</h1><input id="input"><button id="click" onclick="document.querySelector('#native').textContent='Clicked'"><span>Click</span></button><div id="path">${request.url}</div>`,
    );
  });
  let relay: BrowserRelayProcess | undefined,
    host: BrowserPageHost | undefined,
    peer: BrowserRelayPeer | undefined,
    otherHost: BrowserPageHost | undefined,
    otherPeer: BrowserRelayPeer | undefined;
  let deniedRequests = 0, ordinaryFetches = 0;
  const denied = createServer((request, response) => {
    if (request.url === "/denied/fetch") ordinaryFetches++;
    else deniedRequests++;
    response.setHeader("Access-Control-Allow-Origin", "*");
    response.end("FOREIGN");
  });
  const identity: BrowserRunIdentity = {
    sessionId: randomUUID(),
    runId: randomUUID(),
    connectionId: randomUUID(),
    generation: 1,
    role: "root",
    mode: "agent",
    sourceCwd: options.root,
    executionCwd: options.root,
  };
  let current: BrowserRunIdentity | null = identity;
  try {
    if (process.argv.includes("--desktop-permission-ui-only") ||
        process.argv.includes("--browser-auto-approval-only") ||
        process.argv.includes("--browser-manual-tabs-only") ||
        process.argv.includes("--browser-dialog-only")) {
      await runOriginalBrowserUiSmoke(window, options.root, options.service);
      status = 0;
      return;
    }
    await new Promise<void>((done) => denied.listen(0, "127.0.0.1", done));
    await new Promise<void>((done) => fixture.listen(0, "127.0.0.1", done));
    const address = fixture.address();
    if (!address || typeof address === "string")
      throw new Error("Browser fixture unavailable");
    const url = `http://127.0.0.1:${address.port}`;
    const tenTabsOnly = process.argv.includes("--browser-ten-tabs-only");
    if (!tenTabsOnly) await checkInputOverlay(window, options.root, url);
    if (process.argv.includes("--browser-input-overlay-only")) {
      status = 0;
      return;
    }
    if (!tenTabsOnly)
      for (const tier of ["readonly", "ask"] as const)
        await runBrowserConsentSmoke(options.root, tier);
    if (process.argv.includes("--browser-consent-only")) {
      status = 0;
      return;
    }
    const runtime = await resolveOmpRuntimeResources(resolve("build"));
    host = new BrowserPageHost({
      current: () => current,
      access: async (_identity, target) => {
        if (target.protocol !== "file:" && target.origin !== url)
          throw new Error("Fixture website denied");
      },
      profileId: () => identity.sessionId,
      onChange: () => {
        const target = host?.targets(identity.sessionId)[0];
        if (target)
          host?.mount(window, identity.sessionId, target.targetId, {
            x: 0,
            y: 0,
            width: 640,
            height: 480,
          });
      },
    });

    relay = new BrowserRelayProcess(runtime);
    const connection = await relay.start(identity);
    peer = new BrowserRelayPeer(host);
    await peer.connect(connection);
    const otherIdentity = {
      ...identity,
      sessionId: randomUUID(),
      runId: randomUUID(),
      connectionId: randomUUID(),
    };
    otherHost = new BrowserPageHost({
      current: () => otherIdentity,
      access: async () => {},
      profileId: () => otherIdentity.sessionId,
    });
    await otherHost.createTarget(otherIdentity, url + "/foreign");
    const otherConnection = await relay.start(otherIdentity);
    otherPeer = new BrowserRelayPeer(otherHost);
    await otherPeer.connect(otherConnection);
    const discovery = (await fetch(connection.endpoint + "/json/list", {
      headers: { Authorization: "Bearer " + connection.agentToken },
    }).then((result) => result.json())) as any[];
    if (discovery.length !== 0)
      throw new Error("Native relay discovery exposed another page");
    const marker = "bosagent-unsent-form";
    await host.createTarget(identity, url);
    const draftPage = host.firstPage(identity.sessionId);
    if (!draftPage) throw new Error("Form fixture page was not created");
    await draftPage.view.webContents.executeJavaScript(
      `(() => { const input = document.querySelector("#input"); input.value = ${JSON.stringify(marker)}; document.querySelector("#native").textContent = "spa-kept"; return true; })()`,
    );
    await host.attach(identity, draftPage.tabId);
    const contentsId = draftPage.view.webContents.id;
    await host.revokeAutomation(identity.sessionId, true);
    const kept = host.firstPage(identity.sessionId);
    if (!kept || kept.view.webContents.id !== contentsId)
      throw new Error("Takeover replaced a page that had no agent script");
    const keptValue = await kept.view.webContents.executeJavaScript(
      "document.querySelector('#input').value + '|' + document.querySelector('#native').textContent",
    );
    if (keptValue !== `${marker}|spa-kept`)
      throw new Error("Unsubmitted page state was lost: " + String(keptValue));
    console.log("BOSAGENT_FORM_RETAINED_OK");
    host.closeTarget(identity.sessionId, draftPage.targetId);
    const nativeBase = join(
      runtime.runtimeDirectory,
      "node_modules",
      "@oh-my-pi",
      "pi-coding-agent",
    );
    const script = `import assert from 'node:assert/strict';
import {createBrowserPrelude} from ${JSON.stringify(join(nativeBase, "src/tools/browser.ts"))};
import {Settings} from ${JSON.stringify(join(nativeBase, "src/config/settings.ts"))};
import {releaseTabsForOwner} from ${JSON.stringify(join(nativeBase, "src/tools/browser/tab-supervisor.ts"))};
import {setBrowserContext} from ${JSON.stringify(join(runtime.runtimeDirectory, "scripts/omp-browser-transport.mjs"))};
const input=JSON.parse(await Bun.stdin.text());const nativeOwner='browser-smoke';
await setBrowserContext({action:'begin',identity:input.identity,endpoint:input.endpoint,agentToken:input.agentToken},nativeOwner,releaseTabsForOwner);
const session={cwd:input.root,settings:Settings.isolated(),getSessionId:()=>nativeOwner};const browser=createBrowserPrelude(session);
const call=async parameters=>{const result=await browser.invoke({...parameters,timeout:15},{signal:AbortSignal.timeout(20000),toolCallId:'browser-smoke-call'});if(result.isError)throw Error('Native browser returned an error');return result;};
try{
 await call({action:'open',url:input.url});
 const text=await call({action:'call',chain:[{method:'text',args:['#native']}]});assert.equal(text.details.value,'Native browser fixture');
 await call({action:'call',chain:[{method:'fill',args:['#input','Native fill']}]});
 const value=await call({action:'call',chain:[{method:'value',args:['#input']}]});assert.equal(value.details.value,'Native fill');
 await call({action:'call',chain:[{method:'click',args:['#click']}]});
 const clicked=await call({action:'call',chain:[{method:'text',args:['#native']}]});assert.equal(clicked.details.value,'Clicked');
 const image=await call({action:'call',chain:[{method:'screenshot',args:[]}]});const content=image.content.find(item=>item.type==='image');assert.ok(content?.data);await Bun.write(input.root+'/native-browser.png',Buffer.from(content.data,'base64'));
 for(const scale of [1,2]){
  await call({action:'open',url:input.url+'/scale-'+scale,viewport:{width:640,height:480,scale}});
  const scaled=await call({action:'call',chain:[{method:'screenshot',args:[]}]});assert.ok(scaled.content.some(item=>item.type==='image'&&item.data));
 }
 console.log('BOSAGENT_NATIVE_BROWSER_SCALE_OK deviceScaleFactor=1,2 actual-viewport-and-screenshot');
 await call({action:'open',url:input.url+'/next'});
 const tabs=await call({action:'tabs'});assert.equal(JSON.stringify(tabs.details).includes('/foreign'),false);
 await assert.rejects(call({action:'open',url:input.url,app:{cdp_url:input.foreignEndpoint}}),/managed/);
 const next=await call({action:'call',chain:[{method:'text',args:['#path']}]});assert.equal(next.details.value,'/next');
 await Promise.all(Array.from({length:10},(_,i)=>call({action:'open',name:'site-'+i,url:input.url+'/site-'+i})));
 for(let i=0;i<10;i++){
  const page=await call({action:'call',name:'site-'+i,chain:[{method:'text',args:['#path']}]});assert.equal(page.details.value,'/site-'+i);
 }
 console.log('BOSAGENT_NATIVE_RELAY_BROWSER_OK read,fill,click,navigate,screenshot,ten-concurrent-tabs');
}finally{await setBrowserContext({action:'end',identity:input.identity},nativeOwner,releaseTabsForOwner);}
process.exit(0);`;
    const child = spawn(runtime.bunPath, ["--no-env-file", "-e", script], {
      cwd: options.root,
      env: {
        HOME: options.root,
        PI_CODING_AGENT_DIR: join(options.root, "native-config"),
        PI_BROWSER_CMUX: "0",
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    child.stdin.end(
      JSON.stringify({
        identity,
        endpoint: connection.endpoint,
        agentToken: connection.agentToken,
        foreignEndpoint: otherConnection.endpoint,
        url,
        root: options.root,
      }),
    );
    let output = "",
      error = "";
    child.stdout.on("data", (chunk) => {
      output += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      error += chunk.toString();
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
    const exit = await new Promise<number | null>((done, reject) => {
      child.once("exit", done);
      child.once("error", reject);
    });
    clearTimeout(timer);
    if (exit !== 0)
      throw new Error(
        "Native relay browser failed: " +
          error.slice(-3000) +
          (output ? "\nNative relay output: " + output.slice(-3000) : ""),
      );
    if (!output.includes("BOSAGENT_NATIVE_RELAY_BROWSER_OK"))
      throw new Error("Native browser evidence missing");
    console.log(output.trim());
    const retained = host.targets(identity.sessionId);
    if (retained.length !== 11 || Array.from({ length: 10 }, (_, i) =>
      url + '/site-' + i).some((site) => !retained.some((target) => target.url === site)))
      throw new Error("Concurrent browser pages were lost after releasing native control");
    console.log("BOSAGENT_BROWSER_TEN_TABS_RETAINED_OK");
    if (tenTabsOnly) {
      await checkBrowserRunRetention(host, identity);
      status = 0;
      return;
    }
    if (
      host.firstPage(identity.sessionId)?.view.webContents.getURL() !==
      url + "/next"
    )
      throw new Error(
        "Native browser did not navigate the owned embedded page",
      );
    const owned = host.firstPage(identity.sessionId)!;
    const nodeAccess = await owned.view.webContents.executeJavaScript(
      "typeof require+'|'+typeof process+'|'+typeof window.bosagent",
    );
    if (nodeAccess !== "undefined|undefined|undefined")
      throw Error("Owned page exposed a privileged API");
    const beforeWindows = BrowserWindow.getAllWindows().length;
    await owned.view.webContents.executeJavaScript(
      "window.open('/popup');true",
    );
    if (BrowserWindow.getAllWindows().length !== beforeWindows)
      throw Error("Popup escaped the owned page");
    const deniedAddress = denied.address();
    if (!deniedAddress || typeof deniedAddress === "string")
      throw Error("Denied fixture unavailable");
    foreignUrl = `http://127.0.0.1:${deniedAddress.port}/denied`;
    await owned.view.webContents.executeJavaScript(
      `(()=>{const frame=document.createElement('iframe');frame.src=${JSON.stringify(foreignUrl)};document.body.append(frame);return fetch(${JSON.stringify(foreignUrl + "/fetch")}).then(r=>r.text())})()`,
    );
    await new Promise((done) => setTimeout(done, 50));
    if (deniedRequests || ordinaryFetches !== 1)
      throw Error("Document authorization or ordinary subresource behavior changed");
    await owned.view.webContents.loadURL(url + "/redirect").catch(() => {});
    if (deniedRequests)
      throw Error("Unauthorized redirect reached another origin");
    let cancelledDownload = false;
    owned.view.webContents.session.once("will-download", (event) => {
      cancelledDownload = event.defaultPrevented;
    });
    await owned.view.webContents.loadURL(url + "/download").catch(() => {});
    await new Promise((done) => setTimeout(done, 100));
    if (!cancelledDownload)
      throw Error("Download was not cancelled before persistence");
    const preview = join(options.root, "preview");
    await mkdir(preview);
    await writeFile(
      join(preview, "index.html"),
      '<link rel="stylesheet" href="style.css"><h1 id="asset">Workspace preview</h1>',
    );
    await writeFile(join(preview, "style.css"), "#asset{color:rgb(1,2,3)}");
    await owned.view.webContents.loadFile(join(preview, "index.html"));
    if (
      (await owned.view.webContents.executeJavaScript(
        "getComputedStyle(document.querySelector('#asset')).color",
      )) !== "rgb(1, 2, 3)"
    )
      throw Error("Authorized workspace resource failed");
    const scan = async (path: string): Promise<void> => {
      for (const entry of await readdir(path, { withFileTypes: true })) {
        const file = join(path, entry.name);
        if (entry.isDirectory()) await scan(file);
        else if (/\.(json|jsonl|log|yaml|md)$/.test(file)) {
          const text = await readFile(file, "utf8");
          for (const token of [
            connection.agentToken,
            connection.peerToken,
            otherConnection.agentToken,
            otherConnection.peerToken,
          ])
            if (text.includes(token))
              throw Error("Private browser token persisted");
        }
      }
    };
    await scan(options.root);
    host.authority.page(identity, owned.tabId);
    current = null;
    host.detachAll(identity.sessionId);

    console.log(
      "BOSAGENT_BROWSER_HOST_SMOKE_OK global-cdp=disabled private-host=unreachable",
    );
    await peer.dispose();
    await otherPeer.dispose();
    otherHost.dispose();
    host.dispose();
    await relay.dispose();
    await runOriginalBrowserUiSmoke(window, options.root, options.service);
    status = 0;
  } catch (error) {
    console.error("BOSAGENT_BROWSER_SMOKE_FAILED", error);
  } finally {
    closeBrowserUiSmoke();
    current = null;
    await peer?.dispose();
    await otherPeer?.dispose();
    otherHost?.dispose();
    host?.dispose();
    await relay?.dispose();
    fixture.closeAllConnections();
    fixture.close();
    denied.closeAllConnections();
    denied.close();
    await options.shutdown();
    app.exit(status);
  }
}
