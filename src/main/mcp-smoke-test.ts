import { app, type BrowserWindow } from "electron";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createOmpDataPaths, resolveOmpDataPaths } from "./omp/data-paths.js";
import { CustomOpenAiCompatibleStore } from "./omp/custom-openai-compatible-store.js";
import { createLocalCredentialStore } from "./local-credential-store.js";
import { OmpDesktopProjection } from "./omp/desktop-projection.js";
import { createChatModelFixture, waitForChatCondition } from "../../tests/helpers/chat-model-fixture.js";

let consent: "approve" | "hold" | "deny" = "approve";
let model: Awaited<ReturnType<typeof createChatModelFixture>>;

export async function prepareMcpSmoke(root: string): Promise<void> {
  const modelKey = "bounded-mcp-fixture";
  model = await createChatModelFixture(modelKey);
  const paths = await createOmpDataPaths(root);
  const store = new CustomOpenAiCompatibleStore(paths);
  const connection = await store.create({
    label: "MCP fixture model",
    baseUrl: model.baseUrl,
    models: [{ id: "chat-fixture", name: "MCP fixture model" }],
  });
  await createLocalCredentialStore(join(paths.hostRoot, "secrets-v1")).set(connection.credentialStoreKey, modelKey);
  const desktop = new OmpDesktopProjection(paths);
  await desktop.saveAuthCatalog(connection.providerId, connection.models, "chat-fixture");
  await desktop.workspace({ action: "setLocale", locale: "zh-CN" });
  await mkdir(join(root, "workspace"), { recursive: true });
}

export async function completeMcpSmokeOAuthBrowser(raw: string): Promise<void> {
  const url = new URL(raw);
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.pathname !== "/authorize") throw new Error("Invalid isolated MCP OAuth fixture");
  void fetch(url, { signal: AbortSignal.timeout(5000) }).catch(() => undefined);
}

import {
  assertNoPlaintext as assertNoPlaintextSecret,
  waitForDom,
} from "./smoke-harness.js";

const waitFor = (window: BrowserWindow, condition: string) =>
  waitForDom(window, condition, {
    timeoutMs: 15000,
    errorPrefix: "MCP check timed out",
    ignoreErrors: true,
  });

const assertNoPlaintext = (root: string, sentinel: string) =>
  assertNoPlaintextSecret(root, sentinel, "MCP secret persisted as plaintext");

/** Isolated real Electron/preload/original-page check against a controlled MCP server. */
export async function runMcpSmokeTest(window: BrowserWindow, options: { root: string; shutdown(): Promise<void> }): Promise<void> {
  const sentinel = "bosagent-mcp-desktop-private-sentinel";
  const requests: string[] = [];
  let authenticatedDiscovery = 0;
  let origin = "";
  const server = createServer(async (req, res) => {
    requests.push(`${req.method} ${req.url}`);
    const target = new URL(req.url!, origin);
    if (target.pathname.includes("oauth-protected-resource")) { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ resource: origin + "/oauth-mcp", authorization_servers: [origin] })); return; }
    if (target.pathname.includes("oauth-authorization-server")) { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ issuer: origin, authorization_endpoint: origin + "/authorize", token_endpoint: origin + "/token", client_id: "desktop-fixture" })); return; }
    if (target.pathname === "/authorize") {
      if (consent === "hold") { res.writeHead(200).end(); return; }
      const callback = new URL(target.searchParams.get("redirect_uri")!);
      callback.searchParams.set("state", target.searchParams.get("state")!);
      if (consent === "deny") callback.searchParams.set("error", "access_denied");
      else callback.searchParams.set("code", "desktop-fixture-code");
      res.writeHead(302, { location: callback.toString() }).end(); return;
    }
    if (target.pathname === "/token") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ access_token: sentinel, refresh_token: sentinel + "-refresh", expires_in: 3600 })); req.resume(); return; }
    if (target.pathname !== "/public" && (target.pathname === "/denied" || req.headers.authorization !== `Bearer ${sentinel}`)) { res.writeHead(401).end(); return; }
    if (req.method === "GET") { res.writeHead(405).end(); return; }
    if (req.method === "DELETE") { res.writeHead(200).end(); return; }
    let body = "";
    for await (const chunk of req) body += String(chunk);
    try {
      const frame = JSON.parse(body);
      if (frame.id === undefined) { res.writeHead(202).end(); return; }
      if (frame.method === "tools/list" && target.pathname === "/mcp") authenticatedDiscovery++;
      const result = frame.method === "initialize"
        ? { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "desktop-mcp-fixture", version: "1" } }
        : { tools: Array.from({ length: target.pathname === "/public" ? 35 : 1 }, (_, index) => ({
          name: index ? "long_tool_name_".repeat(8) + index : "desktop_probe",
          inputSchema: { type: "object" },
        })) };
      res.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": "desktop-probe" }).end(JSON.stringify({ jsonrpc: "2.0", id: frame.id, result }));
    } catch { res.writeHead(400).end(); }
  });
  let status = 1;
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("MCP desktop fixture unavailable");
    origin = `http://127.0.0.1:${address.port}`;
    const url = origin + "/mcp";
    const sessionId = await window.webContents.executeJavaScript(`(async () => {
      await window.bosagent.workspace({action:'setOnboarding', onboarding:{completed:true,step:'done'}});
      return (await window.bosagent.workspace({action:'create',cwd:${JSON.stringify(join(options.root, "workspace"))}})).current.summary.id;
    })()`);
    const loaded = new Promise<void>(resolve => window.webContents.once("did-finish-load", resolve));
    window.webContents.reload(); await loaded;
    const workState = `window.bosagent.agent({action:'state'}).then(r=>r.states[${JSON.stringify(sessionId)}])`;
    const prompt = (text: string) => window.webContents.executeJavaScript(
      `window.bosagent.agent({action:'prompt',sessionId:${JSON.stringify(sessionId)},text:${JSON.stringify(text)}})`,
    );
    model.delayNext(body => JSON.stringify(body.messages).includes("MCP_WORK_FIRST"));
    model.replyNext("MCP_WORK_FIRST_REPLY");
    await prompt("MCP_WORK_FIRST");
    await waitForChatCondition(() => model.requests.some(body => JSON.stringify(body.messages).includes("MCP_WORK_FIRST")));
    const running = await window.webContents.executeJavaScript(workState);
    if (!running?.busy) throw new Error("Expected a running Work task before saving MCP");
    await window.webContents.executeJavaScript("window.location.hash='/settings/mcp'");
    await waitFor(window, "document.querySelector('[data-testid=mcp-add-server]:enabled')");
    await window.webContents.executeJavaScript("document.querySelector('[data-testid=mcp-add-server]').click()");
    await waitFor(window, "document.querySelector('input[placeholder=\"my-server\"]')");
    const setField = async (selector: string, value: string) => {
      await window.webContents.executeJavaScript(`(() => {
        const input = document.querySelector(${JSON.stringify(selector)});
        const prototype = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(prototype,'value').set.call(input, ${JSON.stringify(value)});
        input.dispatchEvent(new Event('input', {bubbles:true}));
      })()`);
      await new Promise(resolve => setTimeout(resolve, 50));
    };
    await setField('input[placeholder="my-server"]', 'desktop');
    await setField('input[placeholder="http://127.0.0.1:52222/mcp/"]', url);
    await window.webContents.executeJavaScript("document.querySelector('form details').open=true");
    await setField('textarea[placeholder="Authorization=Bearer ..."]', 'Authorization=Bearer ' + sentinel);
    const save = "document.querySelector('button[form=mcp-editor-form]').click()";
    await window.webContents.executeJavaScript(save);
    await waitFor(window, "!document.querySelector('[data-testid=mcp-editor-dialog]') && document.querySelector('[data-testid=mcp-page] [role=status]')?.textContent.includes('已保存，下次运行 Work 时生效')");
    const afterSave = await window.webContents.executeJavaScript(workState);
    if (!afterSave?.busy || afterSave.runId !== running.runId || requests.length)
      throw new Error("Saving MCP altered the running Work task or connected the new server");
    model.releaseNext();
    await waitFor(window, `${workState}.then(s=>!s.busy && s.text.includes('MCP_WORK_FIRST_REPLY'))`);
    model.replyNext("MCP_WORK_SECOND_REPLY");
    await prompt("MCP_WORK_SECOND");
    await waitFor(window, `${workState}.then(s=>!s.busy && s.text.includes('MCP_WORK_SECOND_REPLY'))`);
    const second = model.requests.find(body => JSON.stringify(body.messages).includes("MCP_WORK_SECOND"));
    if (!authenticatedDiscovery || !JSON.stringify(second?.messages ?? []).includes("MCP_WORK_FIRST_REPLY"))
      throw new Error("The next Work turn did not load MCP with its credentials and prior history");
    process.stdout.write("BOSAGENT_MCP_DEFERRED_ADD_OK\n");
    requests.length = 0;
    const savedProbe = "document.querySelector('[data-testid=mcp-page] button[title=\"测试连接\"]:enabled')";
    const pageStatus = "document.querySelector('[data-testid=mcp-page] [role=status]')?.textContent";
    const editorHasStatus = (message: string) =>
      `[...document.querySelectorAll('[data-testid=mcp-editor-dialog] [role=status]')].some(item=>item.textContent?.includes(${JSON.stringify(message)}))`;
    await waitFor(window, savedProbe);
    await window.webContents.executeJavaScript(savedProbe + ".click()");
    await waitFor(window, pageStatus + "?.includes('desktop-mcp-fixture')");
    const configPath = join(resolveOmpDataPaths(options.root).ompConfigDirectory, "mcp.json");
    const before = await readFile(configPath, "utf8");
    await window.webContents.executeJavaScript("[...document.querySelectorAll('button')].find(item => /^(编辑|Edit)$/.test(item.textContent?.trim() ?? '')).click()");
    await waitFor(window, "document.querySelector('input[placeholder=\"http://127.0.0.1:52222/mcp/\"]')");
    const setUrl = async (value: string) => {
      await window.webContents.executeJavaScript(`(() => {
        const input = document.querySelector('input[placeholder="http://127.0.0.1:52222/mcp/"]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input, ${JSON.stringify(value)});
        input.dispatchEvent(new Event('input', {bubbles:true}));
      })()`);
      await new Promise(resolve => setTimeout(resolve, 50));
    };
    const clickFormProbe = () => window.webContents.executeJavaScript("[...document.querySelectorAll('.mcp-editor-actions button')].find(item => /^(测试连接|Test connection|接続をテスト)$/.test(item.textContent?.trim() ?? '')).click()");
    await setUrl(url.replace("/mcp", "/unsaved")); await clickFormProbe();
    await waitFor(window, editorHasStatus("desktop-mcp-fixture"));
    await waitFor(window, editorHasStatus("发现 1 个工具"));
    await setUrl(url.replace("/mcp", "/denied"));
    await waitFor(window, "!document.querySelector('.mcp-probe-result')");
    await clickFormProbe();
    await waitFor(window, editorHasStatus("服务器拒绝了访问"));
    if (await readFile(configPath, "utf8") !== before) throw new Error("Unsaved original MCP tests changed the native configuration");
    if (!["POST /unsaved", "POST /denied", "DELETE /mcp", "DELETE /unsaved"].every(item => requests.includes(item)))
      throw new Error("MCP probe request trace: " + requests.join(", "));
    await setUrl(url + '?edited=1');
    await window.webContents.executeJavaScript(save);
    await waitFor(window, "!document.querySelector('form') && document.body.textContent.includes('?edited=1')");
    if (JSON.parse(await readFile(configPath, 'utf8')).mcpServers.desktop.url !== url + '?edited=1') throw new Error('Original Edit/Save did not update native config');
    const toggle = () => window.webContents.executeJavaScript("[...document.querySelectorAll('li')].find(item=>item.querySelector('strong')?.textContent==='desktop').querySelectorAll('button')[1].click()");
    await toggle();
    await waitFor(window, "[...document.querySelectorAll('li')].some(item=>item.querySelector('strong')?.textContent==='desktop' && [...item.querySelectorAll('button')].some(button=>/^(启用|Enable)$/.test(button.textContent.trim())&&!button.disabled))");
    if (JSON.parse(await readFile(configPath, 'utf8')).mcpServers.desktop.enabled !== false) throw new Error('Original Disable did not persist');
    await toggle();
    await waitFor(window, "[...document.querySelectorAll('li')].some(item=>item.querySelector('strong')?.textContent==='desktop' && [...item.querySelectorAll('button')].some(button=>/^(停用|禁用|Disable)$/.test(button.textContent.trim())&&!button.disabled))");
    const reloaded = new Promise<void>(resolve => window.webContents.once('did-finish-load', resolve));
    window.webContents.reload(); await reloaded;
    await waitFor(window, "document.body.textContent.includes('?edited=1') && document.querySelector('button[title=\"测试连接\"]')");
    if (JSON.parse(await readFile(configPath, 'utf8')).mcpServers.desktop.enabled !== true) throw new Error('Original Enable did not survive reload');
    await window.webContents.executeJavaScript("[...document.querySelectorAll('li')].find(item=>item.querySelector('strong')?.textContent==='desktop').querySelectorAll('button')[3].click()");
    await waitFor(window, "document.querySelector('[data-testid=mcp-delete-confirm]:enabled')");
    await window.webContents.executeJavaScript("document.querySelector('[data-testid=mcp-delete-confirm]').click()");
    await waitFor(window, "document.querySelector('[data-testid=mcp-page]') && ![...document.querySelectorAll('li strong')].some(item=>item.textContent==='desktop')");
    if (Object.keys(JSON.parse(await readFile(configPath, 'utf8')).mcpServers).length) throw new Error('Original Delete did not remove native config');
    process.stdout.write('BOSAGENT_MCP_CRUD_OK original-buttons=add,edit,save,disable,enable,delete reload=retained\n');
    await window.webContents.executeJavaScript(`(async () => {
      const result = await window.bosagent.agent({action:'mcpConfig'});
      await window.bosagent.agent({action:'saveMcpServer', revision:result.mcp.revision, server:${JSON.stringify({ name: "desktop", enabled: true, transport: "streamable-http", url: origin + "/oauth-mcp", authMode: "oauth" })}});
    })()`);
    const reload = new Promise<void>(resolve => window.webContents.once("did-finish-load", resolve));
    window.webContents.reload(); await reload;
    await waitFor(window, "document.querySelector('button[title=\"使用系统浏览器登录\"]')");
    const login = () => window.webContents.executeJavaScript("document.querySelector('button[title=\"使用系统浏览器登录\"]').click()");
    await login();
    await waitFor(window, "[...document.querySelectorAll('button')].some(item => item.textContent.trim() === '退出登录' && !item.disabled)");
    await assertNoPlaintext(options.root, sentinel);
    await window.webContents.executeJavaScript("[...document.querySelectorAll('button')].find(item => item.textContent.trim() === '退出登录').click()");
    await waitFor(window, "document.querySelector('button[title=\"使用系统浏览器登录\"]') && document.body.textContent.includes('已退出登录。')");
    process.stdout.write("BOSAGENT_MCP_OAUTH_PATH_OK original-buttons=login,logout plaintext=absent cloud=unverified\n");
    consent = "hold"; await login();
    await waitFor(window, "[...document.querySelectorAll('button')].some(item => item.textContent.trim() === '取消授权')");
    const cancelEnabled = await window.webContents.executeJavaScript("[...document.querySelectorAll('button')].some(item => item.textContent.trim() === '取消授权' && !item.disabled)");
    if (!cancelEnabled) throw new Error("Original MCP OAuth Cancel button is disabled while login is pending");
    await window.webContents.executeJavaScript("[...document.querySelectorAll('button')].find(item => item.textContent.trim() === '取消授权').click()");
    await waitFor(window, "document.body.textContent.includes('已取消本次授权。')");
    await assertNoPlaintext(options.root, sentinel);
    window.setMinimumSize(0, 0);
    window.setContentSize(500, 660);
    await waitFor(window, "window.innerWidth <= 500");
    const screenshots = process.env.BOSAGENT_UI_SCREENSHOTS_DIR;
    const tools = "document.querySelector('.mcp-probe-tools')";
    for (const [locale, theme, count, denied] of [
      ["en-US", "light", "35 tools found", "The server denied access"],
      ["ja-JP", "dark", "35 件のツールが見つかりました", "サーバーがアクセスを拒否しました"],
    ]) {
      await window.webContents.executeJavaScript(`(async () => {
        await window.bosagent.workspace({action:'setLocale',locale:${JSON.stringify(locale)}});
        await window.bosagent.workspace({action:'setTheme',theme:${JSON.stringify(theme)}});
      })()`);
      const localized = new Promise<void>(resolve => window.webContents.once("did-finish-load", resolve));
      window.webContents.reload(); await localized;
      await waitFor(window, `document.documentElement.lang === ${JSON.stringify(locale)} && document.querySelector('[data-testid=mcp-add-server]:enabled')`);
      await window.webContents.executeJavaScript("document.querySelector('[data-testid=mcp-add-server]').click()");
      await waitFor(window, "document.querySelector('input[placeholder=\"my-server\"]')");
      await setField('input[placeholder="my-server"]', 'localized');
      await setUrl(origin + "/public"); await clickFormProbe();
      await waitFor(window, editorHasStatus(count));
      await waitFor(window, `${tools} && !${tools}.open`);
      await waitFor(window, "document.querySelector('.mcp-editor-actions').getBoundingClientRect().bottom <= innerHeight");
      if (screenshots) {
        await writeFile(join(screenshots, `mcp-feedback-${locale}.png`), (await window.webContents.capturePage()).toPNG());
      }
      await window.webContents.executeJavaScript(`${tools}.querySelector('summary').click()`);
      await waitFor(window, `${tools}.open && ${tools}.querySelectorAll('code').length === 35 && ${tools}.querySelector('code').textContent === 'desktop_probe'`);
      await waitFor(window, "Array.from(document.querySelectorAll('.mcp-editor-fields, .mcp-probe-result, .mcp-editor-footer')).every(el => el.scrollWidth <= el.clientWidth)");
      await setUrl(origin + "/denied");
      await waitFor(window, "!document.querySelector('.mcp-probe-result')");
      await clickFormProbe();
      await waitFor(window, editorHasStatus(denied));
    }
    process.stdout.write("BOSAGENT_MCP_LOCALIZED_FEEDBACK_OK locales=zh-CN,en-US,ja-JP width=500 themes=light,dark\n");
    process.stdout.write("BOSAGENT_MCP_SMOKE_OK original-controls=add,edit,save,disable,enable,delete,reload,saved,form,error,oauth-login,oauth-logout,oauth-cancel plaintext=absent model=fixture\n");
    status = 0;
  } catch (error) {
    process.stderr.write(`BOSAGENT_MCP_SMOKE_FAILED: ${error instanceof Error ? error.message : "unknown"}\n`);
  } finally {
    await options.shutdown(); await model.close(); server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    app.exit(status);
  }
}
