import {
  scheduledWait,
  scheduledClick,
  scheduledOpenEditor,
  scheduledField,
} from "./scheduled-tasks-smoke-test.js";
import { app, type BrowserWindow } from "electron";
import { createServer } from "node:http";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { createOmpDataPaths } from "./omp/data-paths.js";
import { CustomOpenAiCompatibleStore } from "./omp/custom-openai-compatible-store.js";
import { createLocalCredentialStore } from "./local-credential-store.js";
import { OmpDesktopProjection } from "./omp/desktop-projection.js";

let fixture: ReturnType<typeof createServer> | undefined;
const received: any[] = [];
export async function prepareTask6dSmoke(root: string): Promise<void> {
  fixture = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    received.push(JSON.parse(Buffer.concat(chunks).toString()));
    response.writeHead(200, { "content-type": "text/event-stream" });
    for (const [delta, finish] of [
      [{ role: "assistant", content: "TASK6D_NATIVE_RESULT" }, null],
      [{}, "stop"],
    ])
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
    response.end("data: [DONE]\n\n");
  });
  await new Promise<void>((done) => fixture!.listen(0, "127.0.0.1", done));
  const address = fixture.address();
  if (!address || typeof address === "string")
    throw new Error("Desktop fixture unavailable");
  const paths = await createOmpDataPaths(root),
    store = new CustomOpenAiCompatibleStore(paths);
  await store.initialize();
  const connection = await store.create({
    label: "Task 6D fixture",
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    api: "openai-completions",
    models: [{ id: "fixture", name: "Task 6D fixture" }],
  });
  await createLocalCredentialStore(
    join(paths.hostRoot, "secrets-v1"),
  ).set(connection.credentialStoreKey, "bounded-task6d-fixture");
  const desktop = new OmpDesktopProjection(paths);
  await desktop.saveAuthCatalog(
    connection.providerId,
    connection.models,
    "fixture",
  );
  await desktop.workspace({ action: "setLocale", locale: "zh-CN" });
  await mkdir(join(root, "workspace"), { recursive: true });
}

import { reloadWindow, setControlledField, waitForDom } from "./smoke-harness.js";

const wait = (window: BrowserWindow, expression: string) =>
  waitForDom(window, expression, {
    timeoutMs: 20000,
    errorPrefix: "Original Task 6D control did not settle",
    ignoreErrors: true,
  });
const reload = reloadWindow;
async function click(
  window: BrowserWindow,
  label: string,
  scope = "document",
): Promise<void> {
  const expression = `[...${scope}.querySelectorAll('button')].find(item=>(item.textContent?.trim()===${JSON.stringify(label)}||item.title===${JSON.stringify(label)}||[...item.querySelectorAll('span')].some(span=>span.textContent?.trim()===${JSON.stringify(label)}))&&!item.disabled)`;
  await wait(window, expression);
  await window.webContents.executeJavaScript(`${expression}.click()`);
}
async function field(
  window: BrowserWindow,
  selector: string,
  value: string,
): Promise<void> {
  await setControlledField(window, selector, value, "Original field missing");
  await new Promise((done) => setTimeout(done, 50));
}

export async function runTask6dSmoke(
  window: BrowserWindow,
  options: { root: string; shutdown(): Promise<void> },
): Promise<void> {
  let status = 1;
  try {
    const source = await window.webContents.executeJavaScript(
      `(async()=>{await window.bosagent.workspace({action:'setOnboarding',onboarding:{completed:true,step:'done'}});return (await window.bosagent.workspace({action:'create',cwd:${JSON.stringify(join(options.root, "workspace"))}})).current.summary.id})()`,
    );
    await reload(window);
    await window.webContents.executeJavaScript(
      "window.location.hash='/settings/experts'",
    );
    await wait(
      window,
      "document.querySelector('[data-testid=settings-experts-page]')",
    );
    await click(window, "新建专家");
    await wait(
      window,
      "[...document.querySelectorAll('h3')].some(item=>item.textContent==='自定义专家')",
    );
    await field(
      window,
      "[...document.querySelectorAll('[data-testid=settings-experts-page] span')].find(item=>item.textContent==='名称').parentElement.querySelector('input')",
      "Task6D expert",
    );
    await field(
      window,
      "[...document.querySelectorAll('[data-testid=settings-experts-page] span')].find(item=>item.textContent==='人设 / 工作方式').parentElement.querySelector('textarea')",
      "TASK6D_FROZEN_PERSONA",
    );
    await click(
      window,
      "保存",
      "document.querySelector('[data-testid=settings-experts-page]')",
    );
    await wait(
      window,
      "(async()=>{const c=(await window.bosagent.agent({action:'experts'})).experts;return c.profiles.some(p=>p.name==='Task6D expert'&&p.persona==='TASK6D_FROZEN_PERSONA')})()",
    );
    await reload(window);
    await wait(
      window,
      "document.querySelector('[data-testid=settings-experts-page]')",
    );
    await click(window, "Task6D expert");
    await wait(
      window,
      "document.querySelector('[data-testid=settings-experts-page] button[role=switch][aria-checked=true]')",
    );
    await window.webContents.executeJavaScript(
      "document.querySelector('[data-testid=settings-experts-page] button[role=switch]').click()",
    );
    await wait(
      window,
      "document.querySelector('[data-testid=settings-experts-page] button[role=switch][aria-checked=false]')",
    );
    await window.webContents.executeJavaScript(
      "document.querySelector('[data-testid=settings-experts-page] button[role=switch]').click()",
    );
    await wait(
      window,
      "document.querySelector('[data-testid=settings-experts-page] button[role=switch][aria-checked=true]')",
    );
    const expertId = await window.webContents.executeJavaScript(
      "(async()=>{const c=(await window.bosagent.agent({action:'experts'})).experts;return c.profiles.find(p=>p.name==='Task6D expert').id})()",
    );
    await window.webContents.executeJavaScript("window.location.hash='/'");
    await reload(window);
    await wait(
      window,
      "document.querySelector('[data-testid=composer-expert] button')",
    );
    await window.webContents.executeJavaScript(
      "document.querySelector('[data-testid=composer-expert] button').click()",
    );
    await wait(
      window,
      "[...document.querySelectorAll('[role=option]')].some(item=>item.textContent.includes('Task6D expert'))",
    );
    await window.webContents.executeJavaScript(
      "[...document.querySelectorAll('[role=option]')].find(item=>item.textContent.includes('Task6D expert')).click()",
    );
    await wait(
      window,
      `window.bosagent.workspace({action:'list'}).then(w=>w.current.summary.pendingExpertId===${JSON.stringify(expertId)})`,
    );
    await wait(
      window,
      "document.querySelector('[data-testid=composer-markdown-editor]')?.getAttribute('contenteditable')==='true'",
    );
    await window.webContents.executeJavaScript(
      "(()=>{const e=document.querySelector('[data-testid=composer-markdown-editor]');e.textContent='TASK6D_EXPERT_TURN';e.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText'}))})()",
    );
    await wait(
      window,
      "[...document.querySelectorAll('button')].some(item=>/发送指令/.test(item.getAttribute('aria-label')??'')&&!item.disabled)",
    );
    await window.webContents.executeJavaScript(
      "[...document.querySelectorAll('button')].find(item=>/发送指令/.test(item.getAttribute('aria-label')??'')&&!item.disabled).click()",
    );
    await wait(
      window,
      "document.body.textContent.includes('TASK6D_NATIVE_RESULT')",
    );
    if (
      !received.some((body) =>
        JSON.stringify(body.messages).includes("TASK6D_FROZEN_PERSONA"),
      )
    )
      throw new Error(
        "Original send did not inject the expert into native OMP",
      );
    const frozen = await window.webContents.executeJavaScript(
      "window.bosagent.workspace({action:'list'}).then(w=>w.current.summary.expertSnapshot)",
    );
    if (frozen?.id !== expertId)
      throw new Error("Original session did not freeze its expert");
    await wait(
      window,
      "window.bosagent.agent({action:'state'}).then(r=>!r.state.busy)",
    );
    await window.webContents.executeJavaScript(
      `(async()=>{const w=await window.bosagent.workspace({action:'list'});const entry=w.current.tree.find(e=>e.kind==='user'&&e.canContinue);if(!entry)throw new Error('Original history fork entry missing');await window.bosagent.agent({action:'fork',sessionId:${JSON.stringify(source)},entryId:entry.id,position:'at'});})()`,
    );
    await reload(window);
    await wait(
      window,
      "document.querySelector('[data-testid=composer-markdown-editor]')?.getAttribute('contenteditable')==='true'",
    );
    const previousCalls = received.length;
    await window.webContents.executeJavaScript(
      "(()=>{const e=document.querySelector('[data-testid=composer-markdown-editor]');e.textContent='TASK6D_EXPERT_FORK';e.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText'}))})()",
    );
    await wait(
      window,
      "[...document.querySelectorAll('button')].some(item=>/发送指令/.test(item.getAttribute('aria-label')??'')&&!item.disabled)",
    );
    await window.webContents.executeJavaScript(
      "[...document.querySelectorAll('button')].find(item=>/发送指令/.test(item.getAttribute('aria-label')??'')&&!item.disabled).click()",
    );
    await wait(
      window,
      "window.bosagent.agent({action:'state'}).then(r=>!r.state.busy&&r.state.text.includes('TASK6D_NATIVE_RESULT'))",
    );
    if (
      received.length <= previousCalls ||
      !JSON.stringify(received.at(-1)?.messages).includes(
        "TASK6D_FROZEN_PERSONA",
      )
    )
      throw new Error("Fork lost its frozen expert at native process startup");
    console.log(
      "BOSAGENT_EXPERT_SMOKE_OK original-controls=create,edit,save,disable,enable,reload,picker,send frozen=retained fork=retained native=OMP-18.4.3 model=local-fixture",
    );

    await window.webContents.executeJavaScript(
      "window.location.hash='/scheduled'",
    );
    await scheduledOpenEditor(window);
    await scheduledField(
      window,
      "[data-testid=scheduled-name]",
      "Task6D schedule",
    );
    await scheduledField(
      window,
      "[data-testid=scheduled-prompt]",
      "TASK6D_SCHEDULED_TURN",
    );
    await scheduledClick(window, "[data-testid=scheduled-save]");
    await scheduledWait(
      window,
      "document.querySelector('article') && !document.querySelector('[data-testid=scheduled-editor]')",
    );
    await scheduledClick(window, "article [data-testid=scheduled-toggle]");
    await scheduledWait(
      window,
      "document.querySelector('article').textContent.includes('已暂停')",
    );
    await scheduledClick(window, "article [data-testid=scheduled-toggle]");
    await scheduledClick(window, "article [data-testid=scheduled-run-now]");
    await scheduledWait(
      window,
      "document.querySelector('article').textContent.includes('最近一次：成功')",
    );
    const scheduledBody = received.find((body) =>
      JSON.stringify(body.messages).includes("TASK6D_SCHEDULED_TURN"),
    );
    if (
      !scheduledBody ||
      scheduledBody.tools.some((t: any) =>
        [
          "write",
          "edit",
          "bash",
          "task",
          "eval",
          "create_scheduled_task",
          "manage_scheduled_tasks",
        ].includes(t.function.name),
      )
    )
      throw new Error("Scheduled OMP turn was not read-only");
    await reload(window);
    await scheduledWait(
      window,
      "document.querySelector('article').textContent.includes('最近一次：成功')",
    );
    await scheduledClick(
      window,
      "article [data-testid=scheduled-open-records]",
    );
    await click(
      window,
      "打开结果会话",
      "document.querySelector('[data-testid=scheduled-details]')",
    );
    await wait(
      window,
      "document.body.textContent.includes('TASK6D_NATIVE_RESULT')",
    );
    await window.webContents.executeJavaScript(
      "window.location.hash='/scheduled'",
    );
    await scheduledClick(window, "article [data-testid=scheduled-more]");
    await scheduledClick(window, "[data-testid=scheduled-delete]");
    await scheduledClick(window, "[data-testid=scheduled-confirm-accept]");
    await scheduledWait(window, "!document.querySelector('article')");
    const saved = JSON.parse(
      await readFile(
        join(options.root, "host", "scheduled", "tasks.json"),
        "utf8",
      ),
    );
    if (
      saved.tasks.length ||
      saved.runs.length ||
      saved.deletions[0]?.runs[0]?.status !== "succeeded"
    )
      throw new Error(
        "Schedule deletion did not atomically retain undo evidence",
      );
    console.log(
      "BOSAGENT_SCHEDULED_SMOKE_OK original-controls=create,pause,resume,run-now,reload,open-result,delete native=OMP-18.4.3 mode=Ask settlement=session_settled cloud=unverified",
    );
    status = 0;
  } catch (error) {
    console.error("BOSAGENT_TASK6D_SMOKE_FAILED", error);
  } finally {
    await options.shutdown();
    fixture?.closeAllConnections();
    fixture?.close();
    app.exit(status);
  }
}
