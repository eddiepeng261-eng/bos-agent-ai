import { runBrowserTabsSmoke } from "./browser-tabs-smoke-test";
import { app, type BrowserWindow } from "electron";
import { createServer, type ServerResponse } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createOmpDataPaths } from "./omp/data-paths";
import { CustomOpenAiCompatibleStore } from "./omp/custom-openai-compatible-store";
import { createLocalCredentialStore } from "./local-credential-store.js";
import { OmpDesktopProjection } from "./omp/desktop-projection";
import type { BrowserService } from "./computer-use/service";
import type { BrowserPageHost } from "./computer-use/page-host";

type SmokeBrowserEntry = {
  host: BrowserPageHost;
  activeTargetId: string;
  phase: "active" | "paused" | "idle";
  operation: Promise<void>;
  connection?: { endpoint: string };
};
function smokeEntry(service: BrowserService, sessionId: string) {
  const entry = (
    service as unknown as { entries: Map<string, SmokeBrowserEntry> }
  ).entries.get(sessionId);
  if (!entry) throw Error("Browser smoke session is missing");
  return entry;
}
let fixture: ReturnType<typeof createServer> | undefined;
let delayedPosts = 0;
let url = "",
  held: ServerResponse | undefined,
  sequence = 0;
type FixtureMessage = { role?: unknown; content?: unknown; [key: string]: unknown };
type FixtureRequest = { messages: FixtureMessage[] };
const requests: FixtureRequest[] = [];
const sessionApprovalOnly = process.argv.includes("--browser-session-approval-only");
const manualTabsOnly = process.argv.includes("--browser-manual-tabs-only");
const dialogOnly = process.argv.includes("--browser-dialog-only");
const manualPageReads = new Map<string, number>();
const finishSlowPage = Promise.withResolvers<void>();
const finishTextReply = Promise.withResolvers<void>();
const manualEvalApprovals = new Set<string>();
let browserSmokeStage: "first" | "takeover" | "resumed" = "first";
function replyChunk(response: ServerResponse, delta: Record<string, unknown>, finish: string | null) {
    response.write(
      "data: " +
        JSON.stringify({
          id: "fixture",
          object: "chat.completion.chunk",
          created: 1,
          model: "fixture",
          choices: [{ index: 0, delta, finish_reason: finish }],
        }) +
        "\n\n",
    );
}
function reply(response: ServerResponse, delta: Record<string, unknown>, finish: string) {
  response.writeHead(200, { "content-type": "text/event-stream" });
  replyChunk(response, { role: "assistant", ...delta }, null);
  replyChunk(response, {}, finish);
  response.end("data: [DONE]\n\n");
}
function nativeCode(response: ServerResponse, code: string) {
  reply(
    response,
    {
      tool_calls: [
        {
          index: 0,
          id: "owned-browser-eval-" + ++sequence,
          type: "function",
          function: {
            name: "eval",
            arguments: JSON.stringify({ language: "js", code }),
          },
        },
      ],
    },
    "tool_calls",
  );
}
export async function prepareBrowserUiSmoke(root: string) {
  fixture = createServer(async (request, response) => {
    if (request.url?.startsWith("/manual-page-")) {
      manualPageReads.set(request.url, (manualPageReads.get(request.url) ?? 0) + 1);
      response.setHeader("cache-control", "no-store");
      if (request.url === "/manual-page-redirect") {
        const redirect = new URL(url + "/manual-page-first");
        redirect.hostname = "localhost";
        response.writeHead(302, { location: redirect.href });
        response.end();
        return;
      }
      if (request.url === "/manual-page-slow") await finishSlowPage.promise;
    }
    if (request.url === "/charge") {
      delayedPosts++;
      response.end("charged");
      return;
    }
    if (request.url === "/slow") {
      response.writeHead(200, { "content-type": "text/html" });
      response.write("<h1>Loading</h1>");
      setTimeout(() => response.end("Done"), 2000);
      return;
    }
    if (request.url !== "/v1/chat/completions") {
      response.setHeader("Content-Type", "text/html");
      response.end(
        `<title>Original browser fixture</title><h1 id="native">Native browser fixture</h1><input id="input"><button id="click" onclick="document.querySelector('#native').textContent='Clicked'">Click</button><div id="path">${request.url}</div>`,
      );
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString()) as FixtureRequest;
    requests.push(body);
    if (manualTabsOnly) {
      response.writeHead(200, { "content-type": "text/event-stream" });
      replyChunk(response, { role: "assistant", content: "Checking the page. " }, null);
      await finishTextReply.promise;
      replyChunk(response, { content: `[Open second page](${url}/manual-page-slow) · [Open redirect](${url}/manual-page-redirect)` }, null);
      replyChunk(response, {}, "stop");
      response.end("data: [DONE]\n\n");
      return;
    }
    const messageText = (message: FixtureMessage) =>
      typeof message?.content === "string"
        ? message.content
        : Array.isArray(message?.content)
          ? message.content
              .filter((item): item is { type: string; text: string } =>
                typeof item === "object" &&
                item !== null &&
                "type" in item &&
                item.type === "text" &&
                "text" in item &&
                typeof item.text === "string",
              )
              .map((item) => item.text)
              .join("\n")
          : "";
    let index = -1;
    for (let cursor = body.messages.length - 1; cursor >= 0; cursor--) {
      const message = body.messages[cursor];
      if (
        message?.role === "user" &&
        messageText(message)
          .replaceAll("\\_", "_")
          .includes("BROWSER_ORIGINAL_")
      ) {
        index = cursor;
        break;
      }
    }
    const marker =
      index >= 0
        ? messageText(body.messages[index]).replaceAll("\\_", "_")
        : "";
    console.log(
      "BROWSER_MODEL_STAGE",
      browserSmokeStage,
      marker.includes("TAKEOVER") ? "takeover" : "first",
      index,
    );
    const allTools = body.messages.filter((message) => message.role === "tool");
    const tools = index >= 0
      ? body.messages.slice(index + 1).filter((message) => message.role === "tool")
      : allTools.slice(-1);
    const stage = marker.includes("TAKEOVER") ? "takeover" : browserSmokeStage;
    if (!tools.length) {
      nativeCode(
        response,
        `const tab=await browser.open({url:${JSON.stringify(url + "/native")}});console.log(await tab.text('#native'));await tab.fill('#input','Original fill');console.log(await tab.value('#input'));await tab.click('#click');console.log(await tab.text('#native'));await tab.screenshot();`,
      );
      return;
    }
    if (sessionApprovalOnly && tools.length < 3) {
      nativeCode(response, "console.log('Original fill');console.log(await tab.text('#native'));");
      return;
    }
    if (stage === "takeover" && tools.length === 1) {
      held = response;
      return;
    }
    if (
      tools.some((tool: any) =>
        /Original fill/.test(JSON.stringify(tool.content)),
      )
    )
      reply(response, { content: "BROWSER_ORIGINAL_RESULT" }, "stop");
    else {
      console.error("BROWSER_FIXTURE_TOOL_FAILED", JSON.stringify(tools.map(tool => tool.content)));
      reply(response, { content: "BROWSER_ORIGINAL_NATIVE_FAILED" }, "stop");
    }
  });
  await new Promise<void>((done) => fixture!.listen(0, "127.0.0.1", done));
  const address = fixture.address();
  if (!address || typeof address === "string")
    throw Error("Browser fixture unavailable");
  url = `http://127.0.0.1:${address.port}`;
  const paths = await createOmpDataPaths(root),
    store = new CustomOpenAiCompatibleStore(paths);
  await store.initialize();
  const connection = await store.create({
    label: "Original browser fixture",
    baseUrl: url + "/v1",
    api: "openai-completions",
    models: [{ id: "fixture", name: "Browser fixture" }],
  });
  await createLocalCredentialStore(
    join(paths.hostRoot, "secrets-v1"),
  ).set(connection.credentialStoreKey, "bounded-browser-fixture");
  const desktop = new OmpDesktopProjection(paths);
  await desktop.saveAuthCatalog(
    connection.providerId,
    connection.models,
    "fixture",
  );
  await desktop.workspace({ action: "setLocale", locale: "zh-CN" });
  await mkdir(join(root, "workspace"), { recursive: true });
}
import { waitForDom } from "./smoke-harness.js";

const wait = (window: BrowserWindow, expression: string, timeout = 30_000) =>
  waitForDom(window, expression, {
    timeoutMs: timeout,
    errorPrefix: "Browser control timeout",
    ignoreErrors: true,
  });
async function click(window: BrowserWindow, label: string) {
  const expression = `[...document.querySelectorAll('button')].find(item=>(item.textContent?.trim()===${JSON.stringify(label)}||item.getAttribute('aria-label')===${JSON.stringify(label)})&&!item.disabled)`;
  await wait(window, expression);
  await window.webContents.executeJavaScript(`${expression}.click()`);
}
async function send(window: BrowserWindow, text: string) {
  await wait(
    window,
    "document.querySelector('[data-testid=composer-markdown-editor]')?.getAttribute('contenteditable')==='true'",
  );
  await window.webContents.executeJavaScript(
    `(()=>{const e=document.querySelector('[data-testid=composer-markdown-editor]');e.textContent=${JSON.stringify(text)};e.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText'}))})()`,
  );
  await wait(
    window,
    "[...document.querySelectorAll('button')].some(item=>/发送指令/.test(item.getAttribute('aria-label')??'')&&!item.disabled)",
  );
  await window.webContents.executeJavaScript(
    "[...document.querySelectorAll('button')].find(item=>/发送指令/.test(item.getAttribute('aria-label')??'')&&!item.disabled).click()",
  );
}
async function approvals(
  window: BrowserWindow,
  sessionId: string,
  until: () => Promise<boolean>,
) {
  const end = Date.now() + 40_000;
  while (Date.now() < end) {
    if (await until()) return;
    const response = await window.webContents.executeJavaScript(
      `window.bosagent.agent({action:'state'})`,
    );
    const state = response.states[sessionId] ?? response.state;
    if (state?.ui?.length) {
      const request = state.ui[0],
        label = request.toolCallId
          ? "允许"
          : request.kind === "confirm"
            ? "同意"
            : "确认";
      if (request.title === "Allow tool: browser")
        throw Error("Managed browser must use Main's scoped approvals, not the generic OMP prompt");
      console.log(
        "BROWSER_UI_APPROVAL",
        request.kind,
        Boolean(request.toolCallId),
        request.choices?.map((choice: any) => choice.id).join(",") ?? "native",
      );
      if (request.choices?.some((choice: { id: string }) => choice.id === "allow_persist")) {
        const positioned = await window.webContents.executeJavaScript(
          `(()=>{const panel=document.querySelector('[data-testid=website-approval]');return Boolean(panel&&panel.getBoundingClientRect().width>0&&panel.getBoundingClientRect().height>0)})()`,
        );
        if (!positioned) throw Error("Website approval choices are not visible");
        await window.webContents.executeJavaScript(
          "document.querySelector('[data-testid=website-approval-details]').click()",
        );
        await wait(window, "document.querySelector('[data-testid=website-approval-details-content]')");
        const explainsScope = await window.webContents.executeJavaScript(
          `(()=>{const text=document.querySelector('[data-testid=website-approval-details-content]')?.textContent;return text?.includes('适用于所有 BosAgent 会话')&&text?.includes('重启后仍有效')&&text?.includes('本轮结束后失效')})()`,
        );
        if (!explainsScope) throw Error("Website approval does not explain how long each permission lasts");
        await wait(window,
          `['scope','allow','deny'].every(id=>{const button=document.querySelector('[data-testid=website-approval-'+id+']');if(!button||button.disabled)return false;const r=button.getBoundingClientRect();return r.width>0&&r.height>0&&button.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})`,
        );
        await writeFile("/tmp/bosagent-phase1-website-consent.png", (await window.webContents.capturePage()).toPNG());
        const persistentSelected = await window.webContents.executeJavaScript(
          `document.querySelector('[data-testid=website-approval-scope]')?.textContent?.includes('始终允许此网站')`,
        );
        if (!persistentSelected) throw Error("Application-wide website consent must be visibly preselected");
      }
      if (request.toolCallId) {
        await wait(window, "document.querySelector('[data-testid=approval-allow-once]:not(:disabled)')");
        if (sessionApprovalOnly && request.toolName === "eval") {
          manualEvalApprovals.add(request.toolCallId);
          const scopeVisible = await window.webContents.executeJavaScript(
            `document.querySelector('[data-testid=approval-allow-once]')?.textContent?.includes('本会话允许代码执行与文件修改') && document.querySelector('[data-testid=approval-reason]')?.textContent?.includes('Shell、JS/Python')`,
          );
          if (!scopeVisible) throw Error("Isolated eval must explain and offer the session grant");
          await writeFile("/tmp/bosagent-eval-session-approval.png", (await window.webContents.capturePage()).toPNG());
        }
        await window.webContents.executeJavaScript(
          "document.querySelector('[data-testid=approval-allow-once]:not(:disabled)').click()",
        );
      } else if (
        request.choices?.some((choice: { id: string }) => choice.id === "allow_persist")
      ) {
        // Website access uses the explicitly displayed, preselected application scope.
        await wait(window, "document.querySelector('[data-testid=website-approval-allow]:not(:disabled)')");
        await window.webContents.executeJavaScript(
          "document.querySelector('[data-testid=website-approval-allow]').click()",
        );
        await wait(window, `window.bosagent.agent({action:'state'}).then(r=>!r.states[${JSON.stringify(sessionId)}].ui.some(q=>q.id===${JSON.stringify(request.id)}))`);
      } else if (
        request.kind === "select" &&
        request.choices?.some((choice: { id: string }) => choice.id === "allow_run") &&
        !request.choices.some((choice: { id: string }) => choice.id === "allow_persist")
      ) {
        await wait(window, "document.querySelector('[data-testid=inline-choice] button[data-choice-id=allow_run]')");
        await window.webContents.executeJavaScript(
          "document.querySelector('[data-testid=inline-choice] button[data-choice-id=allow_run]').click()",
        );
      } else {
        await click(window, label);
      }
    } else if (!state?.busy && state?.text?.includes("FAILED"))
      throw Error(
        "Original native browser execution failed: " +
          JSON.stringify(
            state.tools.map((tool: any) => ({
              name: tool.name,
              output: tool.output,
              status: tool.status,
            })),
          ),
      );
    await new Promise((done) => setTimeout(done, 50));
  }
  throw Error("Original browser approvals did not finish");
}
async function address(window: BrowserWindow, value: string) {
  await window.webContents.executeJavaScript(
    `(()=>{const input=document.querySelector('input[aria-label^="输入网址"]');if(!input)throw Error('Original address field missing');const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;setter.call(input,${JSON.stringify(value)});input.dispatchEvent(new Event('input',{bubbles:true}));})()`,
  );
  await new Promise((done) => setTimeout(done, 50));
  await window.webContents.executeJavaScript(
    `document.querySelector('input[aria-label^="输入网址"]').form.requestSubmit()`,
  );
}
async function waitUrl(window: BrowserWindow, id: string, path: string) {
  await wait(
    window,
    `window.bosagent.computerUse({action:'snapshot',sessionId:${JSON.stringify(id)}}).then(r=>r.snapshot.url===${JSON.stringify(path)}&&!r.snapshot.isLoading)`,
  );
}
async function fullScreen(window: BrowserWindow, enabled: boolean) {
  if (
    process.platform === "darwin" &&
    process.argv.includes("--browser-smoke-simple-fullscreen")
  ) {
    window.setSimpleFullScreen(enabled);
    await new Promise((done) => setTimeout(done, 300));
    if (window.isSimpleFullScreen() !== enabled)
      throw Error("Simple full-screen state failed");
    return;
  }

  if (window.isFullScreen() === enabled) return;
  await new Promise<void>((done, reject) => {
    const finished = () => {
      clearTimeout(timer);
      done();
    };
    const timer = setTimeout(() => {
      if (enabled) window.removeListener("enter-full-screen", finished);
      else window.removeListener("leave-full-screen", finished);
      reject(Error("Actual full-screen transition timed out"));
    }, 10000);
    if (enabled) window.once("enter-full-screen", finished);
    else window.once("leave-full-screen", finished);
    window.setFullScreen(enabled);
  });
  if (window.isFullScreen() !== enabled)
    throw Error("Actual full-screen state did not change");
}
async function checkLayout(
  window: BrowserWindow,
  service: BrowserService,
  id: string,
) {
  let rect: Record<string, number> | undefined,
    bounds: Electron.Rectangle | undefined,
    visible = false;
  for (let attempt = 0; attempt < 50; attempt++) {
    rect = await window.webContents.executeJavaScript(
      `(()=>{const e=document.querySelector('[data-testid="computer-use-host"]');if(!e)return null;const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,dpr:devicePixelRatio}})()`,
    );
    if (!rect) throw Error("Browser panel host disappeared during layout check");
    const entry = smokeEntry(service, id),
      page = entry.host.findTarget(id, entry.activeTargetId);
    visible = !!page?.view.getVisible();
    bounds = page?.view.getBounds();
    if (
      visible &&
      bounds &&
      ["x", "y", "width", "height"].every(
        (key) => Math.abs(bounds![key as keyof Electron.Rectangle] - Math.round(rect![key]!)) <= 1,
      )
    )
      break;
    await new Promise((done) => setTimeout(done, 50));
  }
  if (!visible)
    throw Error("Owned browser view is not visible");
  if (
    !bounds ||
    !rect ||
    !["x", "y", "width", "height"].every(
      (key) => Math.abs(bounds![key as keyof Electron.Rectangle] - Math.round(rect![key]!)) <= 1,
    )
  )
    throw Error(
      "Original browser view layout differs: " +
        JSON.stringify({ bounds, rect }),
    );
  console.log(
    "BROWSER_UI_LAYOUT",
    window.getContentSize().join("x"),
    "dpr=" + rect.dpr,
  );
}
async function checkNarrowLayout(
  window: BrowserWindow,
  service: BrowserService,
  id: string,
) {
  let state:
      | { browserHost: boolean; panelToggle: boolean; task: boolean }
      | undefined,
    browserVisible: boolean | undefined;
  const entry = smokeEntry(service, id),
    page = entry.host.findTarget(id, entry.activeTargetId);
  for (let attempt = 0; attempt < 50; attempt++) {
    state = await window.webContents.executeJavaScript(
      `(()=>{const visible=e=>!!e&&e.getClientRects().length>0;return {browserHost:!!document.querySelector('[data-testid="computer-use-host"]'),panelToggle:visible(document.querySelector('[data-testid="tree-toggle"]')),task:visible(document.querySelector('[data-testid="workspace-page-layout"]'))}})()`,
    );
    browserVisible = !!page?.view.getVisible();
    if (
      state &&
      !state.browserHost &&
      state.panelToggle &&
      state.task &&
      !browserVisible
    )
      break;
    await new Promise((done) => setTimeout(done, 50));
  }
  if (
    !state ||
    state.browserHost ||
    !state.panelToggle ||
    !state.task ||
    browserVisible
  )
    throw Error(
      "Narrow layout did not collapse the browser preview safely: " +
        JSON.stringify({ state, browserVisible }),
    );
  console.log("BROWSER_UI_NARROW_LAYOUT", window.getContentSize().join("x"));
}
export async function runOriginalBrowserUiSmoke(
  window: BrowserWindow,
  root: string,
  service: BrowserService,
) {
  const source = await window.webContents.executeJavaScript(
    `(async()=>{await window.bosagent.workspace({action:'setOnboarding',onboarding:{completed:true,step:'done'}});return (await window.bosagent.workspace({action:'create',cwd:${JSON.stringify(join(root, "workspace"))}})).current.summary.id})()`,
  );
  const loaded = new Promise<void>((done) =>
    window.webContents.once("did-finish-load", done),
  );
  window.webContents.reload();
  await loaded;
  window.show();
  app.focus({ steal: true });
  window.focus();
  if (manualTabsOnly || dialogOnly) {
    await runManualBrowserTabsSmoke(window, service, source);
    return;
  }
  await window.webContents.executeJavaScript("window.location.hash = '/settings/general'");
  await wait(window, `document.querySelector('[data-testid="settings-computer-permissions"]')`);
  await window.webContents.executeJavaScript(`document.querySelector('[data-testid="settings-computer-permissions"]').click()`);
  await wait(window, `document.querySelector('[data-testid="desktop-permission-guide"]') && !document.querySelector('[data-testid="permission-check"]').disabled`);
  await wait(window, `window.bosagent.computerUse({action:'snapshot',sessionId:null}).then(r=>r.snapshot.permissions.phase==='idle'&&r.snapshot.permissions.checkedAt!==null)`);
  if (await window.webContents.executeJavaScript(`document.querySelector('[data-testid="permission-check"]').disabled`))
    throw Error("Idle settings cannot check permissions");
  // Capture after the modal's CSS entry transition, not its transparent first frame.
  await new Promise(done => setTimeout(done, 400));
  await writeFile("/tmp/bosagent-desktop-permission-guide.png", (await window.webContents.capturePage()).toPNG());
  await window.webContents.executeJavaScript(`document.querySelector('[data-testid="permission-request-screenCapture"]').click()`);
  await wait(window, `document.querySelector('[data-testid="permission-request-accessibility"]') && !document.querySelector('[data-testid="permission-request-accessibility"]').disabled`);
  await window.webContents.executeJavaScript(`document.querySelector('[data-testid="permission-request-accessibility"]').click()`);
  await wait(window, `window.bosagent.computerUse({action:'snapshot',sessionId:null}).then(r=>r.snapshot.permissions.accessibility==='granted'&&r.snapshot.permissions.phase==='idle')`);
  await window.webContents.executeJavaScript(`document.querySelector('[data-testid="permission-done"]').click()`);
  await wait(window, `!document.querySelector('[data-testid="desktop-permission-guide"]')`);
  console.log("BOSAGENT_DESKTOP_PERMISSION_GUIDE_OK idle-check,sequential-request,ready,close fixture-system=true");
  if (process.argv.includes("--desktop-permission-ui-only")) return;
  await window.webContents.executeJavaScript("window.location.hash = '/'");
  const automatic = process.argv.includes("--browser-auto-approval-only");
  if (automatic)
    await window.webContents.executeJavaScript(`(async()=>{
      const {config}=await window.bosagent.agent({action:'config'});
      await window.bosagent.agent({action:'savePermissions',sessionId:${JSON.stringify(source)},
        revision:config.revision,tools:['read','ls','find','grep','write','edit','bash'],localExecutionAccepted:false});
    })()`);
  console.log("BROWSER_UI_STAGE first-send");
  browserSmokeStage = "first";
  await send(window, "BROWSER_ORIGINAL_FIRST");
  if (automatic) {
    await wait(window, "window.bosagent.agent({action:'state'}).then(r=>r.state.ui.length>0||(!r.state.busy&&/BROWSER_ORIGINAL_(RESULT|NATIVE_FAILED)/.test(r.state.text)))", 40_000);
    const result = await window.webContents.executeJavaScript("window.bosagent.agent({action:'state'})");
    if (result.state.ui.length || !result.state.text.includes("BROWSER_ORIGINAL_RESULT"))
      throw Error("Automatic browser flow did not settle without approval: " + JSON.stringify({
        text: result.state.text, ui: result.state.ui.map((request: { title: string }) => request.title),
        tools: result.state.tools.map((tool: { name: string; status: string; output: string }) => ({ name: tool.name, status: tool.status, output: tool.output })),
      }));
  } else await approvals(window, source, async () =>
    window.webContents.executeJavaScript(
      "window.bosagent.agent({action:'state'}).then(r=>!r.state.busy&&r.state.text.includes('BROWSER_ORIGINAL_RESULT'))",
    ),
  );
  if (sessionApprovalOnly) {
    if (manualEvalApprovals.size !== 0) throw Error(`Verified sandboxed eval must not prompt, got ${manualEvalApprovals.size}`);
    console.log("BOSAGENT_BROWSER_SESSION_EVAL_OK actual-sandbox,credential-gateway,three-native-eval-cells,no-code-approval,scoped-website-consent");
    return;
  }
  const snapshot = await service.executeUi({
    action: "snapshot",
    sessionId: source,
  });
  if (
    snapshot.kind !== "snapshot" ||
    snapshot.snapshot.url !== url + "/native" ||
    !snapshot.snapshot.activeTargetId
  )
    throw Error(
      "Native browser did not use the original owned panel: " +
        JSON.stringify(
          snapshot.kind === "snapshot"
            ? {
                url: snapshot.snapshot.url,
                error: snapshot.snapshot.error,
                targets: snapshot.snapshot.targets.length,
              }
            : snapshot.kind,
        ),
    );
  await runBrowserTabsSmoke(window, service, source, snapshot.snapshot);
  if (automatic) {
    console.log("BOSAGENT_BROWSER_AUTOMATIC_EVAL_OK actual-sandbox,credential-gateway,eval,browser-open,read,fill,click,screenshot no-manual-approval");
    return;
  }
  const workspace = await window.webContents.executeJavaScript(
    "window.bosagent.workspace({action:'list'})",
  );
  const artifact = workspace.current.tree.find(
    (entry: any) => entry.tool?.computerUse?.artifactId,
  )?.tool.computerUse;
  if (!artifact)
    throw Error(
      "Actual native screenshot did not reach the original tool preview; host=" +
        snapshot.snapshot.error,
    );
  await wait(
    window,
    "[...document.querySelectorAll('details')].some(e=>e.className.includes('group/process'))",
  );
  await window.webContents.executeJavaScript(
    "[...document.querySelectorAll('details')].find(e=>e.className.includes('group/process')).querySelector('summary').click()",
  );
  await wait(window, "document.querySelector('details[class*=\\\"group/tool\\\"] summary')");
  await window.webContents.executeJavaScript(
    "document.querySelector('details[class*=\\\"group/tool\\\"] summary').click()",
  );
  await wait(window, "document.querySelector('img[src^=\"data:image/\"]')");
  const preview = await service.executeUi({
    action: "previewArtifact",
    sessionId: source,
    artifactId: artifact.artifactId,
  });
  if (preview.kind !== "artifact")
    throw Error("Original screenshot preview missing");
  console.log("BROWSER_UI_STAGE takeover-send");
  browserSmokeStage = "takeover";
  await send(window, "BROWSER_ORIGINAL_TAKEOVER");
  await approvals(window, source, async () => Boolean(held));
  const oldEntry = smokeEntry(service, source),
    oldPage = oldEntry.host.findTarget(source, oldEntry.activeTargetId);
  if (!oldPage) throw Error("Browser smoke target disappeared before takeover");
  const activeIdentity = service.current(source);
  if (!activeIdentity) throw Error("Browser smoke run ended before takeover");
  const draftContents = oldPage.view.webContents;
  await oldEntry.host.sendCdp(
    activeIdentity,
    oldPage.tabId,
    "Runtime.evaluate",
    {
      expression:
        "document.querySelector('#input').value='Unsubmitted takeover draft';setTimeout(()=>fetch('/charge',{method:'POST'}),200)",
    },
  );
  await click(window, "接管");
  await wait(
    window,
    `window.bosagent.computerUse({action:'snapshot',sessionId:${JSON.stringify(source)}}).then(r=>r.snapshot.takeover)`,
  );
  const paused = await service.executeUi({
    action: "snapshot",
    sessionId: source,
  });
  if (
    paused.kind !== "snapshot" ||
    !paused.snapshot.takeover ||
    service.current(source)
  )
    throw Error("Original takeover failed");
  await new Promise((done) => setTimeout(done, 1400));
  if (delayedPosts) throw Error("Revoked Agent timer submitted after takeover");
  await oldEntry.operation;
  if (!draftContents.isDestroyed())
    throw Error("Revoked Agent document is still executing");
  const rebuiltPage = oldEntry.host.findTarget(source, oldEntry.activeTargetId);
  if (!rebuiltPage) throw Error("Browser smoke target was not rebuilt");
  const draft = await rebuiltPage.view.webContents.executeJavaScript(
    "document.querySelector('#input').value",
  );
  console.log(
    `BOSAGENT_BROWSER_TAKEOVER_STATE_BOUNDARY realm=destroyed delayed-posts=${delayedPosts} unsubmitted-draft=${draft === "Unsubmitted takeover draft" ? "retained" : "lost"}`,
  );
  await wait(
    window,
    "document.querySelector('[data-testid=computer-use-panel] [data-testid=computer-use-resume]:not(:disabled)')",
  );
  await window.webContents.executeJavaScript(
    "document.querySelector('[data-testid=computer-use-panel] [data-testid=computer-use-resume]:not(:disabled)').click()",
  );
  await wait(
    window,
    `window.bosagent.computerUse({action:'snapshot',sessionId:${JSON.stringify(source)}}).then(r=>!r.snapshot.takeover)`,
  );
  const resumedAgentState = await window.webContents.executeJavaScript(
    "window.bosagent.agent({action:'state'})",
  );
  if (!service.current(source))
    throw Error(
      "Original resume failed: " +
        JSON.stringify({
          agent: resumedAgentState.states?.[source] ?? resumedAgentState.state,
          snapshot: await service.executeUi({ action: "snapshot", sessionId: source }),
          phase: smokeEntry(service, source).phase,
        }),
    );
  nativeCode(
    held!,
    `const tab=await browser.open({url:${JSON.stringify(url + "/resumed")}});console.log(await tab.text('#native'));console.log('RESUMED_NATIVE_BROWSER');`,
  );
  held = undefined;
  browserSmokeStage = "resumed";
  await approvals(window, source, async () =>
    window.webContents.executeJavaScript(
      "window.bosagent.agent({action:'state'}).then(r=>!r.state.busy&&r.state.text.includes('BROWSER_ORIGINAL_RESULT'))",
    ),
  );
  const resumed = await service.executeUi({
    action: "snapshot",
    sessionId: source,
  });
  if (resumed.kind !== "snapshot" || resumed.snapshot.url !== url + "/resumed")
    throw Error("Explicit resume did not navigate the original view");
  await click(window, "接管");
  await wait(
    window,
    `window.bosagent.computerUse({action:'snapshot',sessionId:${JSON.stringify(source)}}).then(r=>r.snapshot.takeover)`,
  );
  await wait(
    window,
    "document.querySelector('[data-testid=computer-use-panel] [data-testid=computer-use-resume]:not(:disabled)')",
  );
  await window.webContents.executeJavaScript(
    "document.querySelector('[data-testid=computer-use-panel] [data-testid=computer-use-resume]:not(:disabled)').click()",
  );
  await wait(
    window,
    `window.bosagent.computerUse({action:'snapshot',sessionId:${JSON.stringify(source)}}).then(r=>!r.snapshot.takeover)`,
  );
  await address(window, url + "/controls-one");
  await waitUrl(window, source, url + "/controls-one");
  await address(window, url + "/controls-two");
  await waitUrl(window, source, url + "/controls-two");
  await click(window, "后退");
  await waitUrl(window, source, url + "/controls-one");
  await click(window, "前进");
  await waitUrl(window, source, url + "/controls-two");
  await click(window, "重新加载");
  await waitUrl(window, source, url + "/controls-two");
  await address(window, url + "/slow");
  await click(window, "停止加载");
  await wait(
    window,
    `window.bosagent.computerUse({action:'snapshot',sessionId:${JSON.stringify(source)}}).then(r=>!r.snapshot.isLoading)`,
  );
  await address(window, url + "/controls-two");
  await waitUrl(window, source, url + "/controls-two");
  await click(window, "在外部打开");
  for (
    let i = 0;
    i < 100 && !(globalThis as any).__bosagentBrowserSmokeExternal;
    i++
  )
    await new Promise((done) => setTimeout(done, 10));
  if (
    (globalThis as any).__bosagentBrowserSmokeExternal !==
    url + "/controls-two"
  )
    throw Error("Original external-open did not reach the host shell boundary");
  console.log("BROWSER_UI_LAYOUT_CHECK initial");
  await checkLayout(window, service, source);
  window.setSize(850, 760);
  console.log("BROWSER_UI_LAYOUT_CHECK narrow");
  await checkNarrowLayout(window, service, source);
  window.setSize(1260, 820);
  await wait(
    window,
    "document.querySelector('[data-testid=tree-toggle]') !== null",
  );
  await window.webContents.executeJavaScript(
    "document.querySelector('[data-testid=tree-toggle]').click()",
  );
  await wait(
    window,
    "document.querySelector('[data-testid=computer-use-host]') !== null",
  );
  console.log("BROWSER_UI_LAYOUT_CHECK reopened");
  await checkLayout(window, service, source);
  window.show();
  app.focus({ steal: true });
  window.focus();
  await new Promise((done) => setTimeout(done, 200));
  await fullScreen(window, true);
  console.log("BROWSER_UI_LAYOUT_CHECK fullscreen");
  await checkLayout(window, service, source);
  await fullScreen(window, false);
  window.setSize(1260, 820);
  console.log("BROWSER_UI_LAYOUT_CHECK restored");
  await checkLayout(window, service, source);
  await service.executeUi({
    action: "layout",
    sessionId: source,
    visible: true,
    overlay: true,
    bounds: { x: 0, y: 0, width: 600, height: 400 },
  });
  const overlayPage = smokeEntry(service, source).host.findTarget(
    source,
    smokeEntry(service, source).activeTargetId,
  );
  if (overlayPage?.view.getVisible())
    throw Error("Overlay exposes browser view");
  window.emit("resize");
  await new Promise((done) => setTimeout(done, 100));
  await click(window, "设置");
  await wait(
    window,
    `document.querySelector('[data-testid="settings-clear-browsing"]')`,
  );
  await window.webContents.executeJavaScript(
    `document.querySelector('[data-testid="settings-clear-browsing"]').click()`,
  );
  await new Promise((done) => setTimeout(done, 200));
  const cleared = await service.executeUi({
    action: "snapshot",
    sessionId: source,
  });
  if (
    cleared.kind !== "snapshot" ||
    cleared.snapshot.url !== url + "/controls-two"
  )
    throw Error("Clearing browsing data changed the original open page");
  await wait(window, "document.querySelector('.settings-back') !== null");
  await window.webContents.executeJavaScript(
    "document.querySelector('.settings-back').click()",
  );
  await wait(
    window,
    `document.querySelector('[data-testid="computer-use-host"]')`,
  );
  await click(window, "关闭页面");
  await wait(
    window,
    `window.bosagent.computerUse({action:'snapshot',sessionId:${JSON.stringify(source)}}).then(r=>r.snapshot.targets.length<${resumed.snapshot.targets.length})`,
  );
  await send(window, "BROWSER_ORIGINAL_TAKEOVER_CLOSE");
  await approvals(window, source, async () => Boolean(held));
  const closingEntry = smokeEntry(service, source),
    closingPage = closingEntry.host.findTarget(
      source,
      closingEntry.activeTargetId,
    ),
    closingIdentity = service.current(source),
    closingEndpoint = closingEntry.connection?.endpoint;
  if (!closingIdentity || !closingPage)
    throw Error("Window-close fixture did not own an active run");
  const closingContents = closingPage.view.webContents;
  const closingWindow = service.closeWindow();
  if (service.current(source))
    throw Error("Closing window did not synchronously revoke browser control");
  await closingWindow;
  for (let i = 0; i < 100 && !closingContents.isDestroyed(); i++)
    await new Promise((done) => setTimeout(done, 20));
  if (!closingContents.isDestroyed())
    throw Error("Closing window left the owned view alive");
  await closingEntry.operation;
  await fetch(closingEndpoint + "/json/version").then(
    () => {
      throw Error("Closing window left relay listening");
    },
    () => {},
  );
  await closingEntry.host
    .sendCdp(closingIdentity, closingPage.tabId, "Runtime.evaluate", {
      expression: "2",
    })
    .then(
      () => {
        throw Error("Closed window still accepts browser input");
      },
      () => {},
    );
  console.log(
    "BOSAGENT_BROWSER_WINDOW_CLOSE_OK identity=revoked view=destroyed socket=closed",
  );
  console.log(
    "BOSAGENT_BROWSER_ORIGINAL_UI_OK composer,tool-approval,website-approval,panel,takeover,resume,screenshot,address,back,forward,reload,stop,external-dispatch,clear,close,layout native=OMP-18.4.3 model=local-fixture",
  );
  for (const body of requests)
    if (
      /agentToken|peerToken|bosagent_browser_context|webSocketDebuggerUrl/.test(
        JSON.stringify(body),
      )
    )
      throw Error("Private browser transport leaked into the model request");
  fixture?.closeAllConnections();
  fixture?.close();
}

async function runManualBrowserTabsSmoke(window: BrowserWindow, service: BrowserService, sessionId: string) {
  try {
    if (dialogOnly) window.setContentSize(1180, 760);
    await window.webContents.executeJavaScript("window.location.hash = '/'");
    await wait(window, "document.querySelector('[data-testid=tree-toggle]')");
    await window.webContents.executeJavaScript("document.querySelector('[data-testid=tree-toggle]').click()");
    await click(window, "浏览器");
    await wait(window, "document.querySelector('input[aria-label^=\"输入网址\"]')");
    if (dialogOnly) {
      await runBrowserDialogSmoke(window, service, sessionId);
      return;
    }
    await address(window, url + "/manual-page-redirect");
    const firstUrl = new URL(url + "/manual-page-first");
    firstUrl.hostname = "localhost";
    await waitUrl(window, sessionId, firstUrl.href);
    const entry = smokeEntry(service, sessionId);
    const first = entry.activeTargetId;
    const contents = entry.host.findTarget(sessionId, first)!.view.webContents;
    await contents.executeJavaScript("document.querySelector('#input').value = 'unsent'");

    await send(window, "BROWSER_MANUAL_TABS_TEXT_ONLY");
    await wait(window, "document.body.innerText.includes('Checking the page.')");
    const during = await service.executeUi({ action: "snapshot", sessionId });
    if (during.kind !== "snapshot" || during.snapshot.activeTargetId !== first || !during.snapshot.visible ||
        contents.isDestroyed() || await contents.executeJavaScript("document.querySelector('#input').value") !== "unsent")
      throw Error("Text streaming replaced or hid the manual page");
    finishTextReply.resolve();

    const secondUrl = url + "/manual-page-slow";
    const linkFor = (href: string) =>
      `[...document.querySelectorAll('a')].find(a=>a.href===${JSON.stringify(href)})`;
    const link = linkFor(secondUrl);
    const readTabs = () => entry.host.targets(sessionId).map(tab => tab.targetId);
    await wait(window, link);
    await window.webContents.executeJavaScript(`${link}.click(); ${link}.click()`);
    await wait(window, `document.querySelector('input[aria-label^="输入网址"]')?.value===${JSON.stringify(secondUrl)}`);
    const second = entry.activeTargetId;
    if (first === second || entry.host.targets(sessionId).length !== 2)
      throw Error("Clicking a conversation link reused the original page");
    const select = async (tabId: string, expectedUrl: string) => {
      const button = `document.querySelector(${JSON.stringify(`[data-browser-target="${tabId}"]`)})`;
      await window.webContents.executeJavaScript(`${button}.click()`);
      await wait(window, `${button}?.getAttribute('aria-selected')==='true' &&
        document.querySelector('input[aria-label^="输入网址"]')?.value===${JSON.stringify(expectedUrl)}`);
    };
    await select(first, firstUrl.href);
    await window.webContents.executeJavaScript(`${link}.click(); ${link}.click()`);
    await wait(window, `document.querySelector('input[aria-label^="输入网址"]')?.value===${JSON.stringify(secondUrl)}`);
    if (entry.activeTargetId !== second || readTabs().length !== 2)
      throw Error("Clicking a loading link created a duplicate page");
    finishSlowPage.resolve();
    await waitUrl(window, sessionId, secondUrl);
    const secondContents = entry.host.findTarget(sessionId, second)!.view.webContents;
    await secondContents.executeJavaScript("document.querySelector('#input').value = 'second draft'");
    await select(first, firstUrl.href);
    await window.webContents.executeJavaScript(`${link}.click()`);
    await wait(window, `document.querySelector('input[aria-label^="输入网址"]')?.value===${JSON.stringify(secondUrl)}`);
    if (entry.activeTargetId !== second || readTabs().length !== 2 ||
        await secondContents.executeJavaScript("document.querySelector('#input').value") !== "second draft")
      throw Error("Clicking an open link replaced its page or lost its form state");
    await window.webContents.executeJavaScript(`${linkFor(url + "/manual-page-redirect")}.click()`);
    await wait(window, `document.querySelector('input[aria-label^="输入网址"]')?.value===${JSON.stringify(firstUrl.href)}`);
    if (contents.isDestroyed() || await contents.executeJavaScript("document.querySelector('#input').value") !== "unsent" ||
        entry.activeTargetId !== first || readTabs().length !== 2 ||
        manualPageReads.get("/manual-page-first") !== 1 || manualPageReads.get("/manual-page-redirect") !== 1 ||
        manualPageReads.get("/manual-page-slow") !== 1)
      throw Error("Switching tabs or clicking an open redirect caused another document request or lost form state");
    await service.executeUi({ action: "closeTarget", sessionId, targetId: second });
    await window.webContents.executeJavaScript(`${link}.click()`);
    await waitUrl(window, sessionId, secondUrl);
    if (entry.activeTargetId === second || readTabs().length !== 2 || manualPageReads.get("/manual-page-slow") !== 2)
      throw Error("Clicking a link after closing its tab did not open a fresh page");
    console.log("BOSAGENT_BROWSER_MANUAL_TABS_OK redirect,text-stream,new-tab,pending-url,switch,reuse-loading-and-open-links,reopen-after-close");
  } finally {
    finishTextReply.resolve();
    finishSlowPage.resolve();
  }
}

async function runBrowserDialogSmoke(window: BrowserWindow, service: BrowserService, sessionId: string) {
  await wait(window, `document.querySelector('[data-testid="computer-use-host"]')?.getBoundingClientRect().height >= 40`);
  const pageUrl = url + "/dialog-fixture";
  await service.executeUi({ action: "navigate", sessionId, url: pageUrl });
  await waitUrl(window, sessionId, pageUrl);
  const entry = smokeEntry(service, sessionId);
  const targetId = entry.activeTargetId;
  const { view } = entry.host.findTarget(sessionId, targetId)!;
  await view.webContents.executeJavaScript("document.querySelector('#input').value = 'unsent'");
  const visibility = `async (visible) => {
    const result = await window.bosagent.computerUse({action:'snapshot',sessionId:${JSON.stringify(sessionId)}});
    return result.snapshot?.activeTargetId === ${JSON.stringify(targetId)} && result.snapshot.visible === visible;
  }`;
  const expectVisibility = async (visible: boolean) => {
    try {
      await wait(window, `(${visibility})(${visible})`, 3000);
    } catch (error) {
      const result = await service.executeUi({ action: "snapshot", sessionId });
      const snapshot = result.kind === "snapshot" ? result.snapshot : undefined;
      throw Error(`Expected page visibility ${visible}; active target matches: ${snapshot?.activeTargetId === targetId}; projected visibility: ${snapshot?.visible}; mounted: ${window.contentView.children.includes(view)}`, { cause: error });
    }
    if (window.contentView.children.includes(view) !== visible)
      throw Error(`Native view attachment did not match dialog visibility (${visible})`);
  };
  await expectVisibility(true);

  const sessionRow = `document.querySelector('.workspace-session-row button[aria-current="page"]')`;
  await wait(window, sessionRow, 3000);
  await window.webContents.executeJavaScript(`${sessionRow}.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
  const rename = `document.querySelector('input[aria-label="重命名会话"]')`;
  await wait(window, `${rename} === document.activeElement`);
  await expectVisibility(false);
  await click(window, "取消");
  await wait(window, `!${rename}`);
  await expectVisibility(true);

  await window.webContents.executeJavaScript(`document.querySelector('[data-testid="sidebar-search"]').click()`);
  await wait(window, `document.querySelector('dialog[data-testid="conversation-search-dialog"][open]')`);
  await expectVisibility(false);
  await click(window, "关闭搜索");
  await expectVisibility(true);
  if (await view.webContents.executeJavaScript("document.querySelector('#input').value") !== "unsent")
    throw Error("Closing the dialogs did not restore the original page draft");
  console.log("BOSAGENT_BROWSER_DIALOG_OK rename,search,native-unmount,restore,draft-retained");
}

export function closeBrowserUiSmoke() {
  held?.destroy();
  fixture?.closeAllConnections();
  fixture?.close();
}
