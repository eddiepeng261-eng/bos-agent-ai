import type {
  NamedProject,
  Workspace,
  SessionSummary,
} from "../shared/workspace";
import assert from "node:assert/strict";
import { app, dialog, type BrowserWindow } from "electron";
import { mkdir, realpath, rename, stat } from "node:fs/promises";
import { join } from "node:path";

import { waitForDom } from "./smoke-harness.js";

const wait = (window: BrowserWindow, condition: string) =>
  waitForDom(window, condition, {
    timeoutMs: 6000,
    intervalMs: 30,
    errorPrefix: "Project editor condition failed",
  });
async function open(window: BrowserWindow, name: string) {
  const selector = `[data-testid=workspace-sidebar] button[aria-haspopup=menu][aria-label*="${name}"]`;
  await wait(window, `document.querySelector(${JSON.stringify(selector)})`);
  await window.webContents.executeJavaScript(
    `document.querySelector(${JSON.stringify(selector)}).click()`,
  );
  await wait(window, `document.querySelector('[role=menuitem]')`);
  await window.webContents.executeJavaScript(`(() => {
    const item = [...document.querySelectorAll('[role=menuitem]')].find(item => /修改文件夹|Change folder/.test(item.textContent));
    if (!item) throw Error('Project folder action missing'); item.click();
  })()`);
  await wait(
    window,
    `document.querySelector('[data-testid=edit-project-dialog]')`,
  );
}
async function click(window: BrowserWindow, selector: string) {
  await window.webContents.executeJavaScript(
    `document.querySelector(${JSON.stringify(selector)}).click()`,
  );
}
async function cancel(window: BrowserWindow) {
  await window.webContents.executeJavaScript(`(() => {
    const button = [...document.querySelectorAll('[data-testid=edit-project-dialog] button')].find(item => /^(取消|Cancel)$/.test(item.textContent.trim())); button.click();
  })()`);
}

/** Production Renderer/preload/Main/filesystem; only the native chooser result is controlled. */
export async function runProjectEditSmoke(
  window: BrowserWindow,
  capture: (window: BrowserWindow, name: string) => Promise<void>,
) {
  const js = <T = unknown>(code: string): Promise<T> =>
    window.webContents.executeJavaScript(code);
  const before = await js<NamedProject>(
    `window.bosagent.workspace({action:'list'}).then(state=>state.namedProjects.find(item=>item.name==='Desktop project'))`,
  );
  assert.ok(before);
  assert.ok(before.cwd);
  const folder = join(app.getPath("userData"), "Octop1");
  await mkdir(folder, { recursive: true });
  const chosen = await realpath(folder);
  const third = join(await realpath(app.getPath("userData")), "Octop2");
  await mkdir(third, { recursive: true });
  const original = dialog.showOpenDialog;
  let selection: string | null = null;
  dialog.showOpenDialog = (async () => ({
    canceled: selection === null,
    filePaths: selection ? [selection] : [],
  })) as typeof dialog.showOpenDialog;
  const read = () =>
    js<NamedProject>(
      `window.bosagent.workspace({action:'list'}).then(s=>s.namedProjects.find(p=>p.id===${JSON.stringify(before.id)}))`,
    );
  const rows = "document.querySelectorAll('[data-testid=edit-project-folder]')";
  const row = (path: string) =>
    `[...${rows}].find(row=>row.dataset.path===${JSON.stringify(path)})`;
  const pick = async (path: string | null) => {
    selection = path;
    await click(window, "[data-testid=edit-project-choose-folder]");
    await wait(
      window,
      `!document.querySelector('[data-testid=edit-project-choose-folder]').disabled`,
    );
  };
  const snapshot = async (name: string) => {
    await js(
      `Promise.all(document.querySelector('[data-testid=edit-project-dialog]').closest('.modal__backdrop').getAnimations({subtree:true}).map(animation=>animation.finished.catch(()=>{})))`,
    );
    await capture(window, name);
  };
  const setName = async (name: string) => {
    await js(
      `(() => { const input=document.querySelector('[data-testid=edit-project-name]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(name)}); input.dispatchEvent(new Event('input',{bubbles:true})); })()`,
    );
  };
  const save = async (trustPath?: string) => {
    const baseline = await js<Workspace>(`window.bosagent.workspace({action:'list'})`);
    await click(window, "[data-testid=edit-project-save]");
    if (trustPath) {
      await wait(window, `document.querySelector('[data-testid=folder-trust-dialog]')`);
      assert.equal(await js(`document.querySelector('.folder-trust-path').textContent`), trustPath);
      assert.deepEqual((await js<Workspace>(`window.bosagent.workspace({action:'list'})`)).namedProjects, baseline.namedProjects, "trust confirmation precedes the project commit");
      await click(window, ".folder-trust-accept");
    }
    try {
      await wait(
        window,
        `!document.querySelector('[data-testid=edit-project-dialog]')`,
      );
    } catch (error) {
      const detail = await js(
        `({ name: document.querySelector('[data-testid=edit-project-name]')?.value, error: document.querySelector('[data-testid=edit-project-dialog] [role=alert]')?.textContent, folders: [...document.querySelectorAll('[data-testid=edit-project-folder]')].map(row=>row.dataset.path) })`,
      );
      throw new Error(JSON.stringify(detail), { cause: error });
    }
  };
  try {
    await open(window, "Desktop project");
    await pick(null);
    assert.equal(await js(`${rows}.length`), 1);
    await pick(chosen);
    await wait(window, `${rows}.length === 2`);
    assert.equal(await js(`!!document.querySelector('[data-testid=folder-trust-dialog]')`), false, "choosing a folder only edits the draft");
    await pick(chosen);
    assert.equal(
      await js(`${rows}.length`),
      2,
      "duplicate selection does not replace or duplicate a source",
    );
    await snapshot("project-edit-light");
    await js(
      `${row(chosen)}.querySelector('[data-testid=edit-project-primary]').click()`,
    );
    assert.equal((await read()).cwd, before.cwd, "primary choice is a draft");
    await cancel(window);
    await wait(
      window,
      `!document.querySelector('[data-testid=edit-project-dialog]')`,
    );
    assert.equal(
      (await read()).sourceFolders,
      undefined,
      "Cancel preserves all host sources",
    );

    await open(window, "Desktop project");
    const missing = join(chosen, "missing");
    await pick(missing);
    await click(window, "[data-testid=edit-project-save]");
    await wait(
      window,
      `document.querySelector('[role=alert]') && !document.querySelector('[data-testid=edit-project-save]').disabled`,
    );
    assert.equal((await read()).cwd, before.cwd);
    assert.equal(
      await js(`${rows}.length`),
      2,
      "failed Save retains the draft",
    );
    await js(`${row(missing)}.querySelector('button:last-child').click()`);
    await pick(chosen);
    await js(
      `${row(chosen)}.querySelector('[data-testid=edit-project-primary]').click()`,
    );
    await setName("Edited project");
    await pick(third);
    await click(window, "[data-testid=edit-project-save]");
    await wait(window, `document.querySelector('[data-testid=folder-trust-dialog]')`);
    assert.equal(await js(`document.querySelector('.folder-trust-path').textContent`), chosen);
    await click(window, ".folder-trust-accept");
    await wait(window, `document.querySelector('.folder-trust-path')?.textContent === ${JSON.stringify(third)}`);
    await click(window, ".folder-trust-cancel");
    await wait(window, `!document.querySelector('[data-testid=edit-project-save]').disabled`);
    assert.equal((await read()).cwd, before.cwd, "cancelled trust does not save the project");
    assert.equal(await js(`${rows}.length`), 3, "cancelled trust preserves the source draft");
    await js(`${row(third)}.querySelector('button:last-child').click()`);
    await save(chosen);
    assert.equal((await read()).cwd, chosen);
    assert.equal((await read()).name, "Edited project");
    assert.deepEqual((await read()).sourceFolders, [before.cwd, chosen]);

    await js(`window.bosagent.workspace({action:'setTheme',theme:'dark'})`);
    await js("window.location.reload()");
    await open(window, "Edited project");
    await wait(window, `document.documentElement.dataset.theme === 'dark'`);
    assert.equal(
      await js(`${rows}.length`),
      2,
      "reload restores both source folders",
    );
    await snapshot("project-edit-dark");
    await js(`${row(chosen)}.querySelector('button:last-child').click()`);
    await wait(window, `${rows}.length === 1`);
    assert.equal(
      await js(`${row(before.cwd)} !== undefined`),
      true,
      "removing primary retains the remaining folder",
    );
    await save(before.cwd);
    assert.equal((await read()).cwd, before.cwd);
    assert.deepEqual((await read()).sourceFolders, [before.cwd]);
    const bound = await js<Workspace>(
      `window.bosagent.workspace({action:'create',cwd:null,projectId:${JSON.stringify(before.id)}})`,
    );
    const remove = async () => {
      await js(
        `(() => { const b=[...document.querySelectorAll('[data-testid=edit-project-dialog] button')].find(b=>/移除本地项目/.test(b.textContent)); b.click(); })()`,
      );
      await wait(
        window,
        `document.querySelector('[data-testid=edit-project-dialog]').textContent.includes('移除项目？')`,
      );
    };
    await open(window, "Edited project");
    await remove();
    assert.ok(await read());
    await cancel(window);
    await wait(
      window,
      `document.querySelector('[data-testid=edit-project-name]')`,
    );
    await remove();
    await save();
    assert.equal(await read(), undefined);
    assert.equal((await stat(chosen)).isDirectory(), true);
    assert.equal((await stat(before.cwd)).isDirectory(), true);
    const retained = await js<SessionSummary | undefined>(
      `window.bosagent.workspace({action:'list'}).then(s=>s.sessions.find(s=>s.id===${JSON.stringify(bound.createdSessionId)}))`,
    );
    assert.ok(retained);
    assert.equal(retained.cwd, before.cwd);
    assert.equal(retained.projectId, null);
    await js(
      `window.bosagent.workspace({action:'addProject',cwd:${JSON.stringify(chosen)}})`,
    );
    const local = await js<Workspace>(
      `window.bosagent.workspace({action:'create',cwd:${JSON.stringify(chosen)}})`,
    );
    await open(window, "Octop1");
    await pick(before.cwd);
    await save();
    await open(window, "Octop1");
    await js(`${row(before.cwd)}.querySelector('button:last-child').click()`);
    await save();
    await open(window, "Octop1");
    assert.equal(
      await js(
        `document.querySelector('[data-testid=edit-project-name]').readOnly`,
      ),
      false,
    );
    await setName("Local display name");
    await save();
    const promoted = await js<Workspace>(
      `window.bosagent.workspace({action:'list'})`,
    );
    const localProject = promoted.namedProjects.find(
      (project) => project.name === "Local display name",
    );
    assert.ok(localProject);
    assert.equal(localProject.cwd, chosen);
    assert.equal(
      promoted.sessions.find(
        (session) => session.id === local.createdSessionId,
      )!.projectId,
      localProject.id,
    );
    const rebound = join(
      await realpath(app.getPath("userData")),
      "Octop-renamed",
    );
    await rename(chosen, rebound);
    await open(window, "Local display name");
    await pick(rebound);
    // Match the reported interaction: add the renamed folder, then save directly.
    await save(rebound);
    const repaired = await js<Workspace>(
      `window.bosagent.workspace({action:'list'})`,
    );
    assert.equal(
      repaired.namedProjects.find((p) => p.id === localProject.id)!.cwd,
      rebound,
    );
    assert.equal(
      repaired.sessions.find((s) => s.id === local.createdSessionId)!.cwd,
      rebound,
    );
    await js("window.location.reload()");
    await open(window, "Local display name");
    assert.equal(
      await js(
        `${row(rebound)}.querySelector('[data-testid=edit-project-primary]').getAttribute('aria-pressed')`,
      ),
      "true",
    );
    await cancel(window);
    await wait(window, `document.querySelector('[data-testid=permission-tier-trigger]:not(:disabled)')`);
    await click(window, "[data-testid=permission-tier-trigger]");
    await wait(window, `document.querySelector('[data-testid=permission-revoke-workspace]')`);
    await click(window, "[data-testid=permission-revoke-workspace]");
    await wait(window, `document.body.textContent.includes('已撤销记住的工具授权')`);
    const consent = await js<import("../shared/folder-trust").FolderTrustResult>(
      `window.bosagent.folderTrust({action:'prepare',projectEdit:true,path:${JSON.stringify(rebound)}})`,
    );
    assert.equal(consent.status, "confirmation-required", "workspace permission menu revokes folder trust");
    await js(`window.bosagent.folderTrust({action:'respond',allow:false,id:${JSON.stringify(consent.id)}})`);
    await js(`window.bosagent.workspace({action:'setTheme',theme:'light'})`);
    process.stdout.write(
      "BOSAGENT_PROJECT_EDIT_SMOKE_OK save-time-trust,cancel-trust,trust-reuse,workspace-revoke,renamed-folder-rebind,retained-session,reload-primary,multiple-sources,primary,deduplicate,rename,picker-cancel,draft,cancel,failed-save,reload,remove-primary,remove-confirmation,retained-files-and-session,light,dark\n",
    );
  } finally {
    dialog.showOpenDialog = original;
  }
}
