import { app, type BrowserWindow } from "electron";
import { writeFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createChatModelFixture } from "../../tests/helpers/chat-model-fixture.js";
import { createOmpDataPaths } from "./omp/data-paths.js";
import { CustomOpenAiCompatibleStore } from "./omp/custom-openai-compatible-store.js";
import { createLocalCredentialStore } from "./local-credential-store.js";
import { OmpDesktopProjection } from "./omp/desktop-projection.js";
let fixture: Awaited<ReturnType<typeof createChatModelFixture>>;
let projection: OmpDesktopProjection;
let publicAttachmentRoot: string;
let createGate:
  | {
      entered: boolean;
      release: () => void;
      wait: Promise<void>;
      fail: boolean;
    }
  | undefined;
export function wrapChatSmokeProjection(target: OmpDesktopProjection) {
  const workspace = target.workspace.bind(target);
  target.workspace = async (command) => {
    if (command.action === "createChat" && createGate) {
      const gate = createGate;
      gate.entered = true;
      await gate.wait;
      if (createGate === gate) createGate = undefined;
      if (gate.fail) throw new Error("CHAT_CREATE_FAILURE");
    }
    return workspace(command);
  };
}
export function chatSmokeAttachmentPaths() {
  return [join(publicAttachmentRoot, "chat-notes.txt")];
}
function holdCreation(fail: boolean) {
  let release!: () => void;
  const wait = new Promise<void>((r) => (release = r));
  createGate = { entered: false, release, wait, fail };
  return createGate;
}
let connection: Awaited<ReturnType<CustomOpenAiCompatibleStore["create"]>>;
export async function prepareChatSmoke(root: string) {
  publicAttachmentRoot = await mkdtemp(join(tmpdir(), "bosagent-chat-public-"));
  await writeFile(
    join(publicAttachmentRoot, "chat-notes.txt"),
    "CHAT_ATTACHMENT_DESKTOP_A_ONLY",
  );
  fixture = await createChatModelFixture();
  const paths = await createOmpDataPaths(root),
    store = new CustomOpenAiCompatibleStore(paths);
  await store.initialize();
  connection = await store.create({
    label: "Chat fixture",
    baseUrl: fixture.baseUrl,
    api: "openai-completions",
    models: [{ id: "chat-fixture", name: "Chat fixture" }],
  });
  await createLocalCredentialStore(
    join(paths.hostRoot, "secrets-v1"),
  ).set(connection.credentialStoreKey, "chat-smoke-key");
  projection = new OmpDesktopProjection(paths);
  await projection.workspace({
    action: "setOnboarding",
    onboarding: { completed: true, step: "done" },
  });
  await projection.workspace({ action: "setLocale", locale: "en-US" });
  await projection.workspace({ action: "setTheme", theme: "light" });
}
import { reloadWindow, waitForDom } from "./smoke-harness.js";

const wait = (window: BrowserWindow, expr: string) =>
  waitForDom(window, expr, {
    timeoutMs: 20000,
    intervalMs: 40,
    errorPrefix: "Chat control timed out",
    ignoreErrors: true,
  });
async function click(window: BrowserWindow, selector: string) {
  await wait(window, `document.querySelector(${JSON.stringify(selector)})`);
  await window.webContents.executeJavaScript(
    `document.querySelector(${JSON.stringify(selector)}).click()`,
  );
}
async function input(
  window: BrowserWindow,
  value: string,
  selector = "[data-testid=chat-input]",
) {
  await window.webContents.executeJavaScript(
    `(()=>{const el=document.querySelector(${JSON.stringify(selector)});if(el.isContentEditable){el.focus();document.execCommand('selectAll');if(${JSON.stringify(value)}==='')document.execCommand('delete');else document.execCommand('insertText',false,${JSON.stringify(value)});}else{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(value)});el.dispatchEvent(new Event('input',{bubbles:true}));}})()`,
  );
}
const reload = reloadWindow;
export async function runChatSmokeTest(
  window: BrowserWindow,
  options: { root: string; shutdown: () => Promise<void> },
) {
  let stage = "startup";
  try {
    window.setContentSize(1440, 920);
    await wait(
      window,
      "document.querySelector('[data-testid=workspace-mode-chat]')",
    );
    await click(window, "[data-testid=workspace-mode-chat]");
    await wait(window, "document.querySelector('[data-testid=chat-page]')");
    if (
      !(await window.webContents.executeJavaScript(
        "document.querySelector('.chat-model-setup')!==null",
      ))
    )
      throw new Error("Missing no-model configuration entry");
    await projection.saveAuthCatalog(
      connection.providerId,
      connection.models,
      "chat-fixture",
    );
    await reload(window);
    await click(window, "[data-testid=workspace-mode-chat]");
    await wait(window, "document.querySelector('.chat-model')");
    stage = "geometry";
    const geometry = await window.webContents.executeJavaScript(
      `(()=>{const rect=s=>{const r=document.querySelector(s).getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}};return {sidebar:rect('[data-testid=workspace-sidebar]'),content:rect('.chat-home-content'),composer:rect('[data-testid=chat-composer]'),send:rect('[data-testid=chat-send]'),children:[...document.querySelectorAll(".chat-composer-actions > *")].map(e=>({class:e.className,height:e.getBoundingClientRect().height,min:getComputedStyle(e).minHeight,padding:getComputedStyle(e).padding})),assets:[...document.querySelectorAll('[data-testid=chat-page] img')].map(i=>({src:i.getAttribute('src'),loaded:i.complete&&i.naturalWidth>0,width:i.width,height:i.height}))}})()`,
    );
    if (
      // Cube Chat/HomeWorkspace 25536:987: inline sm composer is 640 × 46.
      geometry.sidebar.width !== 250 ||
      geometry.content.width !== 640 ||
      geometry.send.width !== 24 ||
      Math.abs(geometry.composer.height - 46) > 2 ||
      geometry.assets.some((a: { loaded: boolean }) => !a.loaded)
    )
      throw new Error(
        "Chat geometry/asset mismatch " + JSON.stringify(geometry),
      );
    await writeFile(
      "/tmp/bosagent-chat-empty.png",
      (await window.webContents.capturePage()).toPNG(),
    );
    console.log("BOSAGENT_CHAT_GEOMETRY " + JSON.stringify(geometry));
    stage = "attachment";
    await click(window, ".chat-attach");
    await wait(
      window,
      "document.querySelector('.chat-pending-attachments')?.textContent.includes('chat-notes.txt')",
    );
    stage = "send A";
    await input(window, "CHAT_A_DESKTOP_PRIVATE");
    await click(window, "[data-testid=chat-send]");
    await wait(
      window,
      "document.body.textContent.includes('Chat fixture reply')",
    );
    await wait(
      window,
      "window.bosagent.agent({action:'state'}).then(r=>!r.state.busy)",
    );
    stage = "preview";
    await window.webContents.executeJavaScript(
      "[...document.querySelectorAll('[data-testid=chat-page] button')].find(b=>b.textContent.includes('chat-notes.txt')).click()",
    );
    await wait(
      window,
      "document.querySelector('.conversation-file-panel')?.textContent.includes('CHAT_ATTACHMENT_DESKTOP_A_ONLY')",
    );
    await window.webContents.executeJavaScript(
      "document.querySelector('.conversation-file-panel .right-panel-toolbar > button:last-child').click()",
    );
    const a: string = await window.webContents.executeJavaScript(
      "window.bosagent.workspace({action:'list'}).then(w=>w.current.summary.id)",
    );
    stage = "fresh B";
    await click(window, "[data-testid=new-chat]");
    await wait(window, "document.querySelector('.chat-empty')");
    if (
      await window.webContents.executeJavaScript(
        "document.querySelector('[data-testid=chat-page]').textContent.includes('CHAT_A_DESKTOP_PRIVATE')",
      )
    )
      throw new Error("New Chat leaked A");
    await input(window, "CHAT_B_DESKTOP_PRIVATE");
    await click(window, "[data-testid=chat-send]");
    await wait(
      window,
      "document.querySelector('.chat-page')?.textContent.includes('CHAT_B_DESKTOP_PRIVATE')&&document.querySelector('.chat-page')?.textContent.includes('Chat fixture reply')&&!document.querySelector('[data-testid=chat-stop]')",
    );
    const b: string = await window.webContents.executeJavaScript(
      "window.bosagent.workspace({action:'list'}).then(w=>w.current.summary.id)",
    );
    if (a === b) throw new Error("New Chat reused session");
    // Match permission-policy.mjs: only the existing Chat draft, delivery and
    // image capabilities are allowed, never the Work filesystem/tool set.
    const expectedTools = ["create_work_task", "deliver_resources", "draft_scheduled_task", "generate_image"];
    const toolNames = fixture.requests.map((request) => (request.tools ?? [])
      .map((tool) => (tool as { function?: { name?: string } }).function?.name).sort());
    if (toolNames.some((names) => JSON.stringify(names) !== JSON.stringify(expectedTools)))
      throw new Error("Unexpected Chat tool contract " + JSON.stringify(toolNames));
    if (fixture.requests.some(
        (r) =>
          JSON.stringify(r.messages).includes("CHAT_A_DESKTOP_PRIVATE") &&
          JSON.stringify(r.messages).includes("CHAT_B_DESKTOP_PRIVATE"),
      ))
      throw new Error("Model context leaked between Chat sessions");
    stage = "groups";
    await click(window, "[data-testid=add-chat-group]");
    await wait(window, "document.querySelector('[role=dialog] input')");
    await input(window, "Desktop group", "[role=dialog] input");
    await window.webContents.executeJavaScript(
      "document.querySelector('[role=dialog] form')?.requestSubmit() ?? document.querySelector('form[role=dialog]').requestSubmit()",
    );
    await wait(window, "document.querySelector('[data-chat-group]')");
    const group: string = await window.webContents.executeJavaScript(
      "window.bosagent.workspace({action:'list'}).then(w=>w.chatGroups[0].id)",
    );
    await window.webContents.executeJavaScript(
      `window.bosagent.workspace({action:'setChatGroup',sessionId:${JSON.stringify(b)},groupId:${JSON.stringify(group)}})`,
    );
    await wait(
      window,
      `document.querySelector('[data-chat-group="${group}"]')`,
    );
    stage = "navigation and drafts";
    await click(window, "[data-testid=new-chat]");
    await input(window, "B_UNSENT");
    await click(window, "[data-testid=workspace-mode-work]");
    await wait(window, "!document.querySelector('[data-testid=chat-page]')");
    await click(window, "[data-testid=workspace-mode-chat]");
    await wait(
      window,
      "document.querySelector('[data-testid=chat-input]')?.textContent==='B_UNSENT'",
    );
    await window.webContents.executeJavaScript(
      "window.dispatchEvent(new KeyboardEvent('keydown',{key:'n',metaKey:true,bubbles:true}))",
    );
    await wait(
      window,
      "document.querySelector('[data-testid=chat-input]')?.textContent===''",
    );
    for (const fail of [false, true]) {
      stage = fail ? "late creation failure" : "late creation success";
      const gate = holdCreation(fail);
      await input(
        window,
        fail ? "LATE_CREATE_FAILURE_A" : "LATE_CREATE_SUCCESS_A",
      );
      await click(window, "[data-testid=chat-send]");
      await new Promise<void>((resolve, reject) => {
        const end = Date.now() + 10000;
        const check = () => {
          if (gate.entered) return resolve();
          if (Date.now() > end)
            return reject(new Error("Creation gate was not reached"));
          setTimeout(check, 20);
        };
        check();
      });
      await click(window, "[data-testid=new-chat]");
      await input(window, "B_UNSENT");
      gate.release();
      if (!fail)
        await new Promise<void>((resolve, reject) => {
          const end = Date.now() + 15000;
          const check = () => {
            if (
              fixture.requests.some((r) =>
                JSON.stringify(r.messages).includes("LATE_CREATE_SUCCESS_A"),
              )
            )
              return resolve();
            if (Date.now() > end)
              return reject(new Error("Late success request missing"));
            setTimeout(check, 25);
          };
          check();
        });
      await new Promise((r) => setTimeout(r, 800));
      await wait(
        window,
        "document.querySelector('[data-testid=chat-input]')?.textContent==='B_UNSENT'",
      );
      if (
        await window.webContents.executeJavaScript(
          "document.querySelector('.chat-page')?.textContent.includes('LATE_CREATE_')",
        )
      )
        throw new Error("Late creation stole B page");
      await click(window, "[data-testid=new-chat]");
    }
    stage = "concurrent generation";
    fixture.delayNext();
    await input(window, "CHAT_LATE_A");
    await click(window, "[data-testid=chat-send]");
    await wait(
      window,
      "window.bosagent.agent({action:'state'}).then(r=>r.state.busy)",
    );
    await click(window, "[data-testid=new-chat]");
    await input(window, "LATE_B_UNSENT");
    await new Promise<void>((resolve, reject) => {
      const end = Date.now() + 15000;
      const check = () => {
        if (
          fixture.requests.some((r) =>
            JSON.stringify(r.messages).includes("CHAT_LATE_A"),
          )
        )
          return resolve();
        if (Date.now() > end)
          return reject(new Error("Delayed request did not reach fixture"));
        setTimeout(check, 25);
      };
      check();
    });
    fixture.releaseNext();
    await wait(
      window,
      "window.bosagent.agent({action:'state'}).then(r=>Object.values(r.states).every(s=>!s.busy))",
    );
    await wait(
      window,
      "document.querySelector('[data-testid=chat-input]')?.textContent==='LATE_B_UNSENT'",
    );
    stage = "stop";
    fixture.delayNext();
    await input(window, "CHAT_STOP");
    await click(window, "[data-testid=chat-send]");
    await wait(
      window,
      "document.querySelector('[data-testid=chat-stop]')&&!document.querySelector('[data-testid=chat-stop]').disabled",
    );
    await click(window, "[data-testid=chat-stop]");
    await wait(
      window,
      "window.bosagent.agent({action:'state'}).then(r=>!r.state.busy)",
    );
    stage = "archive and group delete";
    await window.webContents.executeJavaScript(
      `window.bosagent.workspace({action:'archive',sessionId:${JSON.stringify(b)}})`,
    );
    await wait(window, `!document.querySelector('[data-chat-session="${b}"]')`);
    await window.webContents.executeJavaScript(
      `window.bosagent.workspace({action:'unarchive',sessionId:${JSON.stringify(b)}})`,
    );
    await wait(window, `document.querySelector('[data-chat-session="${b}"]')`);
    await window.webContents.executeJavaScript(
      `window.bosagent.workspace({action:'deleteChatGroup',groupId:${JSON.stringify(group)}})`,
    );
    await wait(window, "!document.querySelector('[data-chat-group]')");
    stage = "narrow and locale";
    window.setContentSize(800, 700);
    await click(window, "[data-testid=new-chat]");
    await input(window, "Long message\n".repeat(40));
    const overflow = await window.webContents.executeJavaScript(
      "document.documentElement.scrollWidth>window.innerWidth",
    );
    if (overflow) throw new Error("Narrow Chat overflow");
    await window.webContents.executeJavaScript(
      "window.bosagent.workspace({action:'setLocale',locale:'zh-CN'})",
    );
    await wait(
      window,
      "document.querySelector('.chat-home h1')?.textContent.includes('今天想聊')",
    );
    await mkdir(join(options.root, "evidence"), { recursive: true });
    await writeFile(
      "/tmp/bosagent-chat-narrow.png",
      (await window.webContents.capturePage()).toPNG(),
    );
    console.log(
      "BOSAGENT_CHAT_SMOKE_OK native=OMP model=local-fixture controls=send,new,groups,recents,stop,drafts,mode,shortcut,archive,locale,narrow",
    );
    await options.shutdown();
    await fixture.close();
    await rm(publicAttachmentRoot, { recursive: true, force: true });
    app.exit(0);
  } catch (e) {
    console.error("BOSAGENT_CHAT_SMOKE_FAILED stage=" + stage, e);
    await options.shutdown().catch(() => {});
    createGate?.release();
    await fixture?.close().catch(() => {});
    if (publicAttachmentRoot)
      await rm(publicAttachmentRoot, { recursive: true, force: true });
    app.exit(1);
  }
}
