import { app, type BrowserWindow } from "electron";
import { createHash } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { GlobalMemoryProcess } from "./omp/global-memory-process";
import { projectMemoryDirectory, projectMemorySource } from "./omp/project-memory-location";
import { resolveOmpRuntimeResources } from "./omp/runtime-resolver";
import { pcResourceIdentity } from "./bos-sdk/pc-binding-state";
import type { BindingSnapshot } from "../shared/bos-sdk";
import { resolveOmpDataPaths } from "./omp/data-paths";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";

/** Production Renderer/preload/Main against a disposable application profile. */
export async function runMemorySettingsSmoke(window: BrowserWindow) {
  const root = app.getPath("userData");
  if (!root.startsWith(join(tmpdir(), "bosagent-ui-parity-smoke-")))
    throw new Error("Memory smoke requires an isolated profile");
  const js = <T = unknown>(source: string): Promise<T> =>
    window.webContents.executeJavaScript(source, true);
  async function wait(source: string) {
    const end = Date.now() + 20_000;
    while (!(await js(source))) {
      if (Date.now() > end) {
        const state = await js(
          "({route:location.hash,scope:document.querySelector('[data-memory-scope=project]')?.getAttribute('aria-pressed'),selected:document.querySelector('[data-testid=memory-project-picker]')?.textContent,content:document.querySelector('.memory-content')?.textContent})",
        );
        throw new Error(`Memory UI wait failed: ${source}; state=${JSON.stringify(state)}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
  }
  async function click(selector: string) {
    await wait(
      `!!document.querySelector(${JSON.stringify(selector)}) && !document.querySelector(${JSON.stringify(selector)}).disabled`,
    );
    await js(`document.querySelector(${JSON.stringify(selector)}).click()`);
  }
  async function memoryAction(action: string) {
    await click(".memory-entry [data-memory-action=menu]");
    await click(`[role=menuitem][data-memory-action=${action}]`);
  }
  await js("location.hash='/settings/general'");
  await wait("!!document.querySelector('[data-testid=settings-general-page]')");
  if (
    await js(
      "!!document.querySelector('[data-testid=settings-memory-enabled]')",
    )
  )
    throw new Error("General settings still contain the memory switch");
  await js(`(() => {
    window.__memoryLoadingObserved = null;
    new MutationObserver(() => {
      const loading = document.querySelector('.memory-loading[role=status]');
      if (!loading) return;
      window.__memoryLoadingObserved = {
        cells: loading.querySelectorAll('[data-cube-loader=memory] > span').length,
        height: loading.getBoundingClientRect().height,
      };
    }).observe(document.body, { childList: true, subtree: true });
  })()`);
  await js("location.hash='/settings/memory'");
  await wait(
    "document.querySelector('[data-testid=settings-memory-enabled]')?.getAttribute('aria-checked')==='true'",
  );
  const binding = await js<BindingSnapshot>("window.bosagent.bindingRead()");
  const identity = pcResourceIdentity(binding);
  if (identity) {
    const loading = await js<{ cells: number; height: number } | null>(
      "window.__memoryLoadingObserved",
    );
    if (loading?.cells !== 9 || loading.height < 220)
      throw new Error(`Memory query loading state is incomplete: ${JSON.stringify(loading)}`);
  }
  await click("[data-testid=settings-memory-enabled]");
  await wait(
    "document.querySelector('[data-testid=settings-memory-enabled]')?.getAttribute('aria-checked')==='false' && !document.querySelector('[data-testid=settings-memory-enabled]').disabled",
  );
  const screenshots = process.env.BOSAGENT_UI_SCREENSHOTS_DIR;
  const saved = await js<{ snapshot: { enabled: boolean } }>(
    "window.bosagent.memory({action:'settings'})",
  );
  if (saved.snapshot.enabled) throw new Error("Memory switch did not persist");
  const loaded = new Promise<void>((resolve) =>
    window.webContents.once("did-finish-load", () => resolve()),
  );
  window.webContents.reload();
  await loaded;
  await wait(
    "document.querySelector('[data-testid=settings-memory-enabled]')?.getAttribute('aria-checked')==='false' && !document.querySelector('[data-testid=settings-memory-enabled]').disabled",
  );
  await click("[data-testid=settings-memory-enabled]");
  await wait(
    "document.querySelector('[data-testid=settings-memory-enabled]')?.getAttribute('aria-checked')==='true' && !document.querySelector('[data-testid=settings-memory-enabled]').disabled",
  );
  await js("location.hash='/settings/memory'");
  await wait("!!document.querySelector('[data-testid=settings-memory-page]')");
  await wait(
    "document.querySelector('nav [aria-current=page]')?.textContent.includes('Memory')",
  );
  if (!identity) {
    process.stdout.write(
      "BOSAGENT_MEMORY_SETTINGS_UI_OK toggle-persist reload navigation identity-unavailable\n",
    );
  } else {
    const hash = (text: string) =>
      createHash("sha256").update(text).digest("hex");
    const namespace = hash(resolveOmpDataPaths(root).userDataRoot),
      scope = hash(namespace + identity);
    const globalRoot = join(homedir(), ".bosagent", "memory", namespace);
    const runtime = await resolveOmpRuntimeResources(
      app.isPackaged ? process.resourcesPath : join(app.getAppPath(), "build"),
    );
    const worker = new GlobalMemoryProcess(runtime, globalRoot);
    try {
      await worker.run(
        scope,
        {
          operation: "learn",
          text: "以后回答简短",
          session: "ui-fixture",
          version: 0,
          preferences: [
            {
              topic: "response-length",
              condition: "",
              content: "回答简洁",
              evidence: "以后回答简短",
              certainty: "explicit",
            },
          ],
        },
        () => true,
      );
      await js("location.hash='/settings/general'");
      await wait(
        "!!document.querySelector('[data-testid=settings-general-page]')",
      );
      await js("location.hash='/settings/memory'");
      await wait(
        "document.querySelector('.memory-content')?.textContent==='回答简洁'",
      );
      await click("[data-testid=settings-memory-enabled]");
      await wait("!!document.querySelector('.memory-off-alert') && !!document.querySelector('.memory-entry')");
      if (screenshots) {
        await writeFile(
          join(screenshots, "memory-off.png"),
          (await window.webContents.capturePage()).toPNG(),
        );
      }
      await click("[data-testid=settings-memory-enabled]");
      await wait("!document.querySelector('.memory-off-alert')");
      await click(".memory-entry [data-memory-action=menu]");
      await wait("!!document.querySelector('[role=menuitem][data-memory-action=source]')");
      if (screenshots) {
        await mkdir(screenshots, { recursive: true });
        await js("Promise.race([Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => {}))), new Promise(resolve => setTimeout(resolve, 600))])");
        await writeFile(
          join(screenshots, "memory-menu.png"),
          (await window.webContents.capturePage()).toPNG(),
        );
      }
      await click("[role=menuitem][data-memory-action=source]");
      await wait("!!document.querySelector('.memory-evidence blockquote')");
      await memoryAction("source");
      await wait("!document.querySelector('.memory-evidence')");
      await memoryAction("edit");
      await js(
        `(() => { const element=document.querySelector('.memory-entry textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(element,'回答控制在两段以内'); element.dispatchEvent(new Event('input',{bubbles:true})); })()`,
      );
      await click(".memory-entry [data-memory-action=save]");
      await wait(
        "document.querySelector('.memory-content')?.textContent==='回答控制在两段以内'",
      );
      for (const condition of ["技术讨论", ""]) {
        await memoryAction("edit");
        await js(
          `(() => { const element=document.querySelector('[data-memory-condition]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(element,${JSON.stringify(condition)}); element.dispatchEvent(new Event('input',{bubbles:true})); })()`,
        );
        await click(".memory-entry [data-memory-action=save]");
        await wait(`!document.querySelector('[data-memory-condition]') && document.querySelector('.memory-entry').textContent.includes('技术讨论') === ${Boolean(condition)}`);
      }
      await memoryAction("toggle");
      await wait(
        "document.querySelector('.memory-status')?.textContent==='Disabled'",
      );
      await memoryAction("toggle");
      await wait(
        "document.querySelector('.memory-status')?.textContent==='Active'",
      );
      if (screenshots) {
        await mkdir(screenshots, { recursive: true });
        await writeFile(
          join(screenshots, "memory-panel.png"),
          (await window.webContents.capturePage()).toPNG(),
        );
        await js(
          "window.bosagent.workspace({action:'setLocale',locale:'zh-CN'})",
        );
        const localized = new Promise<void>((resolve) =>
          window.webContents.once("did-finish-load", () => resolve()),
        );
        window.webContents.reload();
        await localized;
        await wait(
          "document.querySelector('[data-testid=settings-category-title]')?.textContent==='记忆' && document.querySelector('.memory-content')?.textContent==='回答控制在两段以内'",
        );
        await writeFile(
          join(screenshots, "memory-panel-zh.png"),
          (await window.webContents.capturePage()).toPNG(),
        );
        await js("window.bosagent.workspace({action:'setTheme',theme:'dark'})");
        await wait(
          "document.documentElement.getAttribute('data-theme')==='dark' || document.documentElement.classList.contains('dark')",
        );
        await writeFile(
          join(screenshots, "memory-panel-dark.png"),
          (await window.webContents.capturePage()).toPNG(),
        );
      }
      await memoryAction("delete");
      await wait("document.querySelector('[data-testid=memory-confirm-dialog]')");
      await click("[data-testid=memory-confirm-dialog] .settings-dialog-close");
      await wait("!document.querySelector('[data-testid=memory-confirm-dialog]') && document.querySelector('.memory-entry')");
      await memoryAction("delete");
      await click("[data-testid=memory-confirm-action]");
      await wait(
        "!document.querySelector('.memory-entry') && !document.querySelector('[data-testid=memory-confirm-dialog]')",
      );
      const selected: string[] = [];
      for (const name of ["project-a", "project-b"]) {
        const directory = join(root, name);
        await mkdir(directory, { recursive: true });
        const project = await projectMemorySource(directory);
        if (!project) throw new Error("Could not identify smoke-test project");
        const memoryRoot = await projectMemoryDirectory(globalRoot, scope, project.folderId, true);
        const db = join(memoryRoot, "mnemopi", "mnemopi.db");
        const moduleUrl = pathToFileURL(
          join(
            runtime.runtimeDirectory,
            "node_modules/@oh-my-pi/pi-mnemopi/src/index.ts",
          ),
        ).href;
        const contents = [
          name + " memory",
          ...(name === "project-b"
            ? [
                "项目交付时先确认验收范围，再检查实现与验证结果。".repeat(24) +
                  "此条仅用于验证长内容的展开与收起。",
                "界面操作应保留用户已有的项目选择。",
              ]
            : []),
        ];
        await promisify(execFile)(runtime.bunPath, [
          "--no-env-file",
          "-e",
          `const {Mnemopi}=await import(${JSON.stringify(moduleUrl)}); const memory=new Mnemopi({dbPath:${JSON.stringify(db)},sessionId:'ui-project',noEmbeddings:true,llm:false,reconcile:false}); for(const content of ${JSON.stringify(contents)}) memory.remember(content,{scope:'bank',extract:false,extractEntities:false}); memory.close();`,
        ]);
        const result = await js<{ createdProjectId: string }>(
          `window.bosagent.workspace(${JSON.stringify({ action: "createProject", name: "", cwd: directory, chatWork: 2 })})`,
        );
        selected.push(`named:${result.createdProjectId}`);
      }
      const projectsLoaded = new Promise<void>((resolve) =>
        window.webContents.once("did-finish-load", () => resolve()),
      );
      window.webContents.reload();
      await projectsLoaded;
      await click("[data-memory-scope=project]");
      const waitForProject = (expected: string, other: string) =>
        wait(`(() => {
          const items = [...document.querySelectorAll('.memory-content')].map(item => item.textContent);
          return items.includes(${JSON.stringify(expected)}) && !items.includes(${JSON.stringify(other)});
        })()`);
      for (let index = 0; index < selected.length; index++) {
        await click("[data-testid=memory-project-picker]");
        await click(
          `[role=option][data-key=${JSON.stringify(selected[index])}]`,
        );
        await (index === 0
          ? waitForProject("project-a memory", "project-b memory")
          : waitForProject("project-b memory", "project-a memory"));
      }
      await js("location.hash='/settings/general'");
      await wait(
        "!!document.querySelector('[data-testid=settings-general-page]')",
      );
      await js("location.hash='/settings/memory'");
      await click("[data-memory-scope=project]");
      await waitForProject("project-b memory", "project-a memory");
      await wait(
        "document.querySelector('.memory-content-toggle')?.getAttribute('aria-expanded')==='false'",
      );
      const collapsedHeight = await js<number>(
        "document.querySelector('.memory-content-toggle').previousElementSibling.getBoundingClientRect().height",
      );
      await click(".memory-content-toggle");
      await wait(
        "document.querySelector('.memory-content-toggle')?.getAttribute('aria-expanded')==='true'",
      );
      const expandedHeight = await js<number>(
        "document.querySelector('.memory-content-toggle').previousElementSibling.getBoundingClientRect().height",
      );
      if (expandedHeight <= collapsedHeight || collapsedHeight > 73)
        throw new Error("Memory content did not expand from three lines");
      await click(".memory-content-toggle");
      if (await js("!!document.querySelector('.memory-evidence')"))
        throw new Error(
          "Project memory with no evidence has a redundant source disclosure",
        );
      const selectionReloaded = new Promise<void>((resolve) =>
        window.webContents.once("did-finish-load", () => resolve()),
      );
      window.webContents.reload();
      await selectionReloaded;
      await click("[data-memory-scope=project]");
      await waitForProject("project-b memory", "project-a memory");
      if (
        await js(
          "window.bosagent.workspace({action:'list'}).then(value=>Boolean(value.current))",
        )
      )
        throw new Error("Memory project selector opened a conversation");
      if (screenshots) {
        await js(
          "window.bosagent.workspace({action:'setTheme',theme:'light'})",
        );
        await wait(
          "document.documentElement.getAttribute('data-theme')==='light' || document.documentElement.classList.contains('light')",
        );
        await writeFile(
          join(screenshots, "memory-project-picker.png"),
          (await window.webContents.capturePage()).toPNG(),
        );
        await js("window.bosagent.workspace({action:'setTheme',theme:'dark'})");
        await wait(
          "document.documentElement.getAttribute('data-theme')==='dark' || document.documentElement.classList.contains('dark')",
        );
        await writeFile(
          join(screenshots, "memory-list-dark.png"),
          (await window.webContents.capturePage()).toPNG(),
        );
      }
      process.stdout.write(
        "BOSAGENT_MEMORY_SETTINGS_UI_OK memory-menu-only toggle-persist reload navigation edit disable enable delete project-picker restore-selection no-active-work compact-list content-expand actions-menu no-repeated-source\n",
      );
    } finally {
      await worker.close();
      await rm(globalRoot, { recursive: true, force: true });
    }
  }
}
