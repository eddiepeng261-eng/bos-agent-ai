import { runUsageSmoke } from "./usage-smoke-test";
import { runProjectEditSmoke } from "./project-edit-smoke-test";
import { runApprovalReuseSmoke } from "./approval-reuse-smoke-test";
import { runSessionMessageControlSmoke } from "./session-message-control-smoke-test";
import { runSettingsSmoke } from "./settings-smoke-test";
import { app, BrowserWindow, nativeTheme } from "electron";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { desktopHealthReplySchema } from "../shared/protocol";
import { resolveOmpDataPaths } from "./omp/data-paths";
import type { PinTarget } from "../shared/workspace";
import { runOnboardingConnectionSmoke } from "./onboarding-connection-smoke-test";
import { verifyInitialStartupEntry } from "./startup-loading-smoke-test";
import { runThemeSmoke } from "./theme-smoke-test";
import { runReviewQuerySmoke } from "./review-query-smoke-test";

export async function runSmokeTest(window: BrowserWindow): Promise<void> {
  try {
    const [width, height] = window.getSize();
    if (width !== 1260 || height !== 800)
      throw new Error(`Initial window size differs: ${width}x${height}`);
    process.stdout.write("BOSAGENT_INITIAL_WINDOW_SIZE_OK 1260x800\n");
    const directRuntimeApi = await window.webContents.executeJavaScript(
      "typeof window.bosagent.sendOmpPrompt === 'function' || typeof window.bosagent.importOmpApiKey === 'function'",
    );
    if (directRuntimeApi)
      throw new Error(
        "Obsolete runtime or clipboard-credential API bypasses the original desktop pipeline",
      );
    const reply: unknown = await window.webContents.executeJavaScript(
      "window.bosagent.health()",
      true,
    );
    const health = desktopHealthReplySchema.parse(reply);
    if (health.omp !== "not-connected") {
      throw new Error(
        "smoke test expected the OMP runtime to remain disconnected",
      );
    }
    process.stdout.write("BOSAGENT_SMOKE_OK\n");
    app.exit(0);
  } catch (error) {
    process.stderr.write(
      `BOSAGENT_SMOKE_FAILED: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    app.exit(1);
  }
}

export type UiParitySmokeProfile =
  | "usage"
  | "welcome"
  | "workspace"
  | "project-edit"
  | "sessions"
  | "theme"
  | "settings"
  | "files"
  | "review"
  | "queue"
  | "approvals";

async function captureUi(window: BrowserWindow, name: string): Promise<void> {
  const directory = process.env.BOSAGENT_UI_SCREENSHOTS_DIR;
  if (!directory) return;
  await window.webContents.executeJavaScript(
    "document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))",
  );
  await mkdir(directory, { recursive: true });
  const capture = await window.webContents.capturePage();
  const image =
    process.env.BOSAGENT_UI_REFERENCE === "1"
      ? capture.resize({ width: 1440, height: 920, quality: "best" })
      : capture;
  await writeFile(join(directory, `${name}.png`), image.toPNG());
}

async function exercisePin(
  window: BrowserWindow,
  label: string,
  target: PinTarget,
): Promise<void> {
  for (const pinned of [true, false]) {
    const targetRow = `[data-testid="workspace-sidebar"] button[aria-haspopup="menu"][aria-label*="${label}"]`;
    if ((await missingSelectors(window, [targetRow])).length)
      throw new Error("Pin target menu is unavailable");
    await window.webContents.executeJavaScript(`(() => {
      const button = [...document.querySelectorAll('[data-testid="workspace-sidebar"] button[aria-haspopup="menu"]')].find(item => item.getAttribute('aria-label')?.includes(${JSON.stringify(label)}));
      if (!button) throw new Error('Pin target row is unavailable'); button.click();
    })()`);
    await missingSelectors(window, ['[role="menuitem"]']);
    await window.webContents.executeJavaScript(`(() => {
      const button = [...document.querySelectorAll('[role="menuitem"]')].find(item => /${pinned ? "^置顶$|^Pin$" : "^取消置顶$|^Unpin$"}/.test(item.textContent.trim()));
      if (!button) throw new Error('Pin action is unavailable'); button.click();
    })()`);
    const saved = await window.webContents
      .executeJavaScript(`new Promise(resolve => {
      const deadline = Date.now()+3000; const target = ${JSON.stringify(target)};
      const check = async () => { const workspace = await window.bosagent.workspace({action:'list'});
        const found = workspace.pins.some(item => JSON.stringify(item) === JSON.stringify(target));
        const visible = document.querySelector('[data-testid="pinned-section"]')?.textContent.includes(${JSON.stringify(label)});
        if (found === ${pinned} && (${pinned} ? visible : !visible)) return resolve(true);
        if (Date.now()>deadline) return resolve(false); setTimeout(check,50); }; void check();
    })`);
    if (!saved) throw new Error("Pin did not persist and render");
    if (pinned) {
      const loaded = new Promise<void>((resolve) =>
        window.webContents.once("did-finish-load", resolve),
      );
      window.webContents.reload();
      await loaded;
      if (
        (
          await missingSelectors(window, [
            '[data-testid="pinned-section"] button',
          ])
        ).length
      )
        throw new Error("Pins did not restore after reload");
      await captureUi(window, `pinned-${target.kind}`);
      if (target.kind === "project") {
        await window.webContents.executeJavaScript(
          "document.querySelector('[data-testid=pinned-section] button[aria-haspopup=menu]').click()",
        );
        await missingSelectors(window, ['[role="menuitem"]']);
        await window.webContents.executeJavaScript(
          "[...document.querySelectorAll('[role=menuitem]')].find(item => /^(重命名|Rename)$/.test(item.textContent.trim())).click()",
        );
        await missingSelectors(window, [
          '[data-testid="pinned-section"] input',
        ]);
        const editors = await window.webContents.executeJavaScript(
          "document.querySelectorAll('[data-testid=workspace-sidebar] input').length",
        );
        if (editors !== 1)
          throw new Error(
            `Renaming a pinned project opened ${editors} editors`,
          );
        await window.webContents.executeJavaScript(
          "document.querySelector('[data-testid=pinned-section] input').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))",
        );
      }
    }
  }
}

async function missingSelectors(
  window: BrowserWindow,
  selectors: readonly string[],
): Promise<string[]> {
  const deadline = Date.now() + 3_000;
  let missing = [...selectors];
  do {
    const found: unknown = await window.webContents.executeJavaScript(
      `(${JSON.stringify(selectors)}).filter(selector => !document.querySelector(selector))`,
      true,
    );
    if (
      !Array.isArray(found) ||
      !found.every((item) => typeof item === "string")
    ) {
      throw new Error("UI parity smoke received an invalid DOM result");
    }
    missing = found;
    if (missing.length === 0) return [];
    await new Promise((resolve) => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  return missing;
}

async function exerciseWorkspaceModeTransition(
  window: BrowserWindow,
  mode: "work" | "chat",
) {
  const result = await window.webContents.executeJavaScript(`(async () => {
    document.querySelector('[data-testid=workspace-mode-${mode}]').click();
    let coverage = 1, translation = 0, samples = 0;
    for (let frame = 0; frame < 24; frame++) {
      await new Promise(resolve => requestAnimationFrame(resolve));
      for (const region of document.querySelectorAll('.workspace-mode-region')) {
        if (!region.getBoundingClientRect().width) continue;
        const layers = [...region.querySelectorAll(':scope > .workspace-mode-layer')];
        if (!layers.length) throw new Error('Mode transition has no rendered page');
        const remaining = layers.reduce((value, layer) =>
          value * (1 - Number(getComputedStyle(layer).opacity)), 1);
        coverage = Math.min(coverage, 1 - remaining);
        for (const content of region.querySelectorAll(
          '.workspace-page-layout, .chat-home-content, .chat-message-content, .workspace-navigation, .workspace-composer, .chat-bottom-composer'
        )) {
          const transform = new DOMMatrixReadOnly(getComputedStyle(content).transform);
          translation = Math.max(translation, Math.abs(transform.m41), Math.abs(transform.m42));
        }
        samples++;
      }
    }
    return { coverage, translation, samples };
  })()`);
  if (!result.samples || result.coverage < 0.98 || result.translation > 0.01)
    throw new Error(`Workspace mode must dissolve without flashing or shifting: ${JSON.stringify(result)}`);
  process.stdout.write(
    `BOSAGENT_MODE_TRANSITION_OK mode=${mode} ${JSON.stringify(result)}\n`,
  );
}

export async function runUiParitySmokeTest(
  window: BrowserWindow,
  profile: UiParitySmokeProfile,
): Promise<void> {
  let stage = "start";
  window.webContents.on("console-message", (details) => {
    if (details.level === "error")
      process.stderr.write(`UI_SMOKE_RENDERER_ERROR: ${details.message}\n`);
  });
  try {
    if (profile === "approvals") {
      await runApprovalReuseSmoke(window);
      app.exit(0);
      return;
    }
    if (profile === "queue") {
      await runSessionMessageControlSmoke(window);
      app.exit(0);
      return;
    }
    if (profile === "usage") {
      await runUsageSmoke(window);
      app.exit(0);
      return;
    }
    if (profile === "settings") {
      await runSettingsSmoke(window);
      app.exit(0);
      return;
    }
    if (profile === "theme") {
      await runThemeSmoke(window);
      app.exit(0);
      return;
    }
    if (profile === "files") {
      await runProjectFilesSmoke(window);
      app.exit(0);
      return;
    }
    if (profile === "review") {
      await runReviewQuerySmoke(window);
      app.exit(0);
      return;
    }
    const failures: string[] = [];
    if (profile === "welcome") {
      await verifyInitialStartupEntry(window);
      const missing = await missingSelectors(window, [
        '[data-testid="first-launch-welcome"] h1',
        '[data-testid="first-launch-welcome"] button',
      ]);
      if (missing.length)
        failures.push(`designed welcome screen missing: ${missing.join(", ")}`);
      const text: unknown = await window.webContents.executeJavaScript(
        `['Act Freely. Secure at the Core. Explore with Joy.', '自由行动。 安全为本。愉悦探索。'].includes(
          document.querySelector('[data-testid="first-launch-welcome"] h1')?.getAttribute('aria-label'))`,
        true,
      );
      if (text !== true) failures.push("designed welcome heading missing");
      const mark: unknown = await window.webContents.executeJavaScript(
        "(() => {const img=document.querySelector('[data-testid=\"first-launch-welcome\"] img');return {src:img?.src,loaded:!!img?.naturalWidth}})()",
        true,
      );
      if (
        !mark ||
        typeof mark !== "object" ||
        !("loaded" in mark) ||
        mark.loaded !== true
      )
        failures.push(
          `designed welcome mark did not load: ${JSON.stringify(mark)}`,
        );
      if (!failures.length) await runOnboardingConnectionSmoke(window);
    } else {
      if (profile === "workspace") {
        if (nativeTheme.themeSource !== "light")
          throw new Error(
            "Saved light theme was not applied before opening the window",
          );
        const initialTheme = await window.webContents.executeJavaScript(
          "document.documentElement.dataset.theme",
        );
        if (initialTheme !== "light")
          throw new Error(
            "Saved light theme did not reach the renderer on startup",
          );
      }
      try {
        await window.webContents.executeJavaScript(
          "window.bosagent.workspace({ action: 'setOnboarding', onboarding: { completed: true, step: 'done' } })",
          true,
        );
        const loaded = new Promise<void>((resolve) =>
          window.webContents.once("did-finish-load", resolve),
        );
        window.webContents.reload();
        await loaded;
      } catch {
        failures.push("original workspace onboarding command unavailable");
      }
      await window.webContents.executeJavaScript(
        "window.location.hash = '/'",
        true,
      );
      if (profile === "project-edit") {
        stage = "project-editor-setup";
        await window.webContents.executeJavaScript(`(async () => {
          await window.bosagent.workspace({action:'setLocale',locale:'zh-CN'});
          await window.bosagent.workspace({action:'setTheme',theme:'light'});
          await window.bosagent.workspace({action:'createProject',name:'Desktop project'});
        })()`);
        const loaded = new Promise<void>(resolve => window.webContents.once("did-finish-load", resolve));
        window.webContents.reload();
        await loaded;
        stage = "project-editor";
        await runProjectEditSmoke(window, captureUi);
        app.exit(0);
        return;
      }
      if (profile === "sessions") {
        stage = "session-create";
        await window.webContents.executeJavaScript(
          "window.bosagent.workspace({ action: 'create', cwd: null })",
          true,
        );
        const loaded = new Promise<void>((resolve) =>
          window.webContents.once("did-finish-load", resolve),
        );
        window.webContents.reload();
        await loaded;
        await window.webContents.executeJavaScript(
          "window.location.hash = '/'",
          true,
        );
        const current: unknown = await window.webContents.executeJavaScript(
          "window.bosagent.workspace({ action: 'list' })",
          true,
        );
        if (
          !current ||
          typeof current !== "object" ||
          !("sessions" in current) ||
          !Array.isArray(current.sessions) ||
          current.sessions.length !== 1
        )
          failures.push("persisted session missing after restart");
        const sessionMissing = await missingSelectors(window, [
          '[data-testid="workspace-sidebar"]',
          '[data-testid="workspace-root"]',
        ]);
        if (sessionMissing.length)
          failures.push(
            `original session workspace missing: ${sessionMissing.join(", ")}`,
          );
        const visible: unknown = await window.webContents.executeJavaScript(
          "document.querySelector('[data-testid=\"workspace-sidebar\"]')?.textContent?.includes('新会话') === true",
          true,
        );
        if (visible !== true)
          failures.push(
            "persisted session is not visible in the original sidebar",
          );
        await window.webContents.executeJavaScript(`(() => {
          const sidebar = document.querySelector('[data-testid="workspace-sidebar"]');
          const row = [...sidebar.querySelectorAll('button')].find(item => item.textContent?.trim() === '新会话');
          if (!row) throw new Error('Original session row is unavailable');
          row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        })()`);
        if (
          (
            await missingSelectors(window, [
              '[data-testid="workspace-sidebar"] input[aria-label]',
            ])
          ).length
        )
          failures.push("original rename editor did not open");
        await window.webContents.executeJavaScript(`(() => {
          const input = document.querySelector('[data-testid="workspace-sidebar"] input[aria-label]');
          if (!input) throw new Error('Original rename editor is unavailable');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Desktop rename');
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        })()`);
        const renamed: unknown = await window.webContents.executeJavaScript(
          "new Promise(resolve => { const check = async () => { const state = await window.bosagent.workspace({ action: 'list' }); if (state.sessions[0]?.name === 'Desktop rename') return resolve(true); setTimeout(check, 50); }; void check(); setTimeout(() => resolve(false), 3000); })",
          true,
        );
        if (renamed !== true)
          failures.push("original session rename did not persist");
        stage = "session-pin";
        await exercisePin(window, "Desktop rename", {
          kind: "session",
          sessionId: (current as { sessions: { id: string }[] }).sessions[0]!
            .id,
        });
        stage = "session-menu-open";
        if (
          (
            await missingSelectors(window, [
              '[data-testid="workspace-sidebar"] button[aria-haspopup="menu"][aria-label*="Desktop rename"]',
            ])
          ).length
        )
          failures.push(
            "renamed session row did not render before menu action",
          );
        await window.webContents.executeJavaScript(`(() => {
          const sidebar = document.querySelector('[data-testid="workspace-sidebar"]');
          const menu = [...sidebar.querySelectorAll('button[aria-haspopup="menu"]')].find(item => item.getAttribute('aria-label')?.includes('Desktop rename'));
          if (!menu) throw new Error('Original session actions are unavailable');
          menu.click();
        })()`);
        if (
          (await missingSelectors(window, ['[role="menu"] [role="menuitem"]']))
            .length
        )
          failures.push("original session menu did not open");
        stage = "session-archive-click";
        const archiveEvidence: unknown =
          await window.webContents.executeJavaScript(
            `(() => {
          const archive = [...document.querySelectorAll('[role="menuitem"]')].find(item => /归档|Archive/.test(item.textContent ?? ''));
          if (!archive || archive.disabled) return { items: [...document.querySelectorAll('[role="menuitem"]')].map(item => ({ text: item.textContent, disabled: item.disabled })) };
          archive.click();
          return { clicked: true };
        })()`,
            true,
          );
        if (
          !archiveEvidence ||
          typeof archiveEvidence !== "object" ||
          !("clicked" in archiveEvidence)
        )
          throw new Error(
            `Original archive action is unavailable: ${JSON.stringify(archiveEvidence)}`,
          );
        stage = "session-archive-wait";
        const archived: unknown = await window.webContents.executeJavaScript(
          "new Promise(resolve => { const check = async () => { const state = await window.bosagent.workspace({ action: 'list' }); if (state.archivedSessions[0]?.name === 'Desktop rename' && state.sessions.length === 0) return resolve(true); setTimeout(check, 50); }; void check(); setTimeout(() => resolve(false), 3000); })",
          true,
        );
        if (archived !== true)
          failures.push("original session archive did not persist");
        stage = "session-restore";
        await window.webContents.executeJavaScript(
          "window.location.hash = '/settings/archived'",
          true,
        );
        if (
          (
            await missingSelectors(window, [
              '[data-testid="settings-archived-page"]',
            ])
          ).length
        )
          failures.push("original archived chats page did not render");
        await window.webContents.executeJavaScript(`(() => {
          const page = document.querySelector('[data-testid="settings-archived-page"]');
          const button = [...page.querySelectorAll('button')].find(item => /恢复|Restore/.test(item.textContent ?? ''));
          if (!button || button.disabled) throw new Error('Original restore action is unavailable');
          button.click();
        })()`);
        const restored: unknown = await window.webContents.executeJavaScript(
          "new Promise(resolve => { const check = async () => { const state = await window.bosagent.workspace({ action: 'list' }); if (state.sessions[0]?.name === 'Desktop rename' && state.archivedSessions.length === 0) return resolve(true); setTimeout(check, 50); }; void check(); setTimeout(() => resolve(false), 3000); })",
          true,
        );
        if (restored !== true)
          failures.push("original archived chat restore did not persist");
        await window.webContents.executeJavaScript(
          "window.location.hash = '/'",
          true,
        );
        stage = "project-create";
        if (
          (
            await missingSelectors(window, [
              '[data-testid="workspace-root"]',
              '[data-testid="workspace-sidebar"]',
            ])
          ).length
        )
          failures.push("workspace did not render before project action");
        const createProjectControl: unknown = await window.webContents
          .executeJavaScript(`(() => {
          const sidebar = document.querySelector('[data-testid="workspace-sidebar"]');
          const button = [...sidebar.querySelectorAll('button')].find(item => /新建项目|New project/i.test(item.getAttribute('aria-label') ?? ''));
          if (!button) return { labels: [...sidebar.querySelectorAll('button')].map(item => item.getAttribute('aria-label')).filter(Boolean) };
          button.click();
          return { clicked: true };
        })()`);
        if (
          !createProjectControl ||
          typeof createProjectControl !== "object" ||
          !("clicked" in createProjectControl)
        )
          throw new Error(
            `Original new project control is unavailable: ${JSON.stringify(createProjectControl)}`,
          );
        if (
          (
            await missingSelectors(window, [
              '[data-testid="create-project-dialog"] input',
            ])
          ).length
        )
          failures.push("original create project dialog did not open");
        stage = "project-dialog-submit";
        await window.webContents.executeJavaScript(`(() => {
          const dialog = document.querySelector('[data-testid="create-project-dialog"]');
          const input = dialog?.querySelector('input');
          if (!input) throw new Error('Original project name field is unavailable');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Desktop project');
          input.dispatchEvent(new Event('input', { bubbles: true }));
          const button = [...dialog.querySelectorAll('button')].find(item => /创建项目|Create project/i.test(item.textContent?.trim() ?? ''));
          if (!button) throw new Error('Original project create button is unavailable');
          button.click();
        })()`);
        const createdProject: unknown =
          await window.webContents.executeJavaScript(
            "new Promise(resolve => { const check = async () => { const state = await window.bosagent.workspace({ action: 'list' }); if (state.namedProjects.some(item => item.name === 'Desktop project')) return resolve(true); setTimeout(check, 50); }; void check(); setTimeout(() => resolve(false), 3000); })",
            true,
          );
        if (createdProject !== true)
          failures.push("original project create did not persist");
        stage = "project-menu";
        if (
          (
            await missingSelectors(window, [
              '[data-testid="workspace-sidebar"] button[aria-haspopup="menu"][aria-label*="Desktop project"]',
            ])
          ).length
        )
          failures.push("original project row did not render");
        await window.webContents.executeJavaScript(`(() => {
          const menu = document.querySelector('[data-testid="workspace-sidebar"] button[aria-haspopup="menu"][aria-label*="Desktop project"]');
          if (!menu) throw new Error('Original project menu is unavailable');
          menu.click();
        })()`);
        if (
          (await missingSelectors(window, ['[role="menu"] [role="menuitem"]']))
            .length
        )
          failures.push("original project menu did not open");
        await window.webContents.executeJavaScript(`(() => {
          const item = [...document.querySelectorAll('[role="menuitem"]')].find(button => /重命名|Rename/i.test(button.textContent ?? ''));
          if (!item) throw new Error('Original project rename action is unavailable');
          item.click();
        })()`);
        if (
          (
            await missingSelectors(window, [
              '[data-testid="workspace-sidebar"] input[aria-label]',
            ])
          ).length
        )
          failures.push("original project rename editor did not open");
        await window.webContents.executeJavaScript(`(() => {
          const input = document.querySelector('[data-testid="workspace-sidebar"] input[aria-label]');
          if (!input) throw new Error('Original project rename field is unavailable');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Renamed project');
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        })()`);
        const renamedProject: unknown =
          await window.webContents.executeJavaScript(
            "new Promise(resolve => { const check = async () => { const state = await window.bosagent.workspace({ action: 'list' }); if (state.namedProjects.some(item => item.name === 'Renamed project')) return resolve(true); setTimeout(check, 50); }; void check(); setTimeout(() => resolve(false), 3000); })",
            true,
          );
        if (renamedProject !== true)
          failures.push("original project rename did not persist");
        stage = "project-remove";
        const project = await window.webContents.executeJavaScript(
          "window.bosagent.workspace({action:'list'}).then(state=>state.namedProjects.find(item=>item.name==='Renamed project'))",
        );
        stage = "project-pin";
        await exercisePin(window, "Renamed project", {
          kind: "project",
          projectId: project.id,
        });
        stage = "project-remove-bound-session";
        const bound = await window.webContents.executeJavaScript(
          `window.bosagent.workspace({action:'create',cwd:null,projectId:${JSON.stringify(project.id)}})`,
        );
        const sessionId = bound.current.summary.id;
        await window.webContents.executeJavaScript("window.location.reload()");
        stage = "project-remove-open-menu";
        if (
          (
            await missingSelectors(window, [
              '[data-testid="workspace-sidebar"] button[aria-haspopup="menu"][aria-label*="Renamed project"]',
            ])
          ).length
        )
          failures.push("renamed project row did not persist");
        await window.webContents.executeJavaScript(
          `document.querySelector('[data-testid="workspace-sidebar"] button[aria-haspopup="menu"][aria-label*="Renamed project"]').click()`,
        );
        if (
          (await missingSelectors(window, ['[role="menu"] [role="menuitem"]']))
            .length
        )
          failures.push("original project remove menu did not open");
        stage = "project-remove-menu-item";
        await window.webContents.executeJavaScript(`(() => {
          const item = [...document.querySelectorAll('[role="menuitem"]')].find(button => /^(移除|Remove)$/.test(button.textContent?.trim() ?? ''));
          if (!item) throw new Error('Original project remove action is unavailable');
          item.click();
        })()`);
        if (
          (
            await missingSelectors(window, [
              '[role="alertdialog"] #remove-project-title',
            ])
          ).length
        )
          failures.push("original remove confirmation did not open");
        const beforeConfirm = await window.webContents.executeJavaScript(
          "window.bosagent.workspace({action:'list'})",
        );
        if (
          !beforeConfirm.namedProjects.some(
            (item: { id: string }) => item.id === project.id,
          )
        )
          failures.push("project was removed before the original confirmation");
        await window.webContents.executeJavaScript(`(() => {
          const button = [...document.querySelectorAll('[role="alertdialog"] button')].find(item => /移除项目|Remove project/i.test(item.textContent ?? ''));
          if (!button) throw new Error('Original remove confirmation button is unavailable');
          button.click();
        })()`);
        const removed = await window.webContents
          .executeJavaScript(`new Promise(resolve => {
          const check = async () => { const state = await window.bosagent.workspace({action:'list'});
            if (!state.namedProjects.some(item=>item.id===${JSON.stringify(project.id)})) return resolve(state); setTimeout(check,50); }; void check(); setTimeout(()=>resolve(null),3000);
        })`);
        const retained = removed?.sessions.find(
          (item: { id: string }) => item.id === sessionId,
        );
        if (
          !retained ||
          retained.projectId !== null ||
          retained.cwd !== bound.current.summary.cwd
        )
          failures.push("removing a named project lost or rebound its session");
        if (!(await stat(project.cwd)).isDirectory())
          failures.push("removing a named project deleted its directory");
        process.stdout.write(
          "BOSAGENT_UI_PARITY_SCENARIO_OK project-remove original-confirmation=required directory=retained session=detached-retained\n",
        );
        stage = "archived-delete-fixtures";
        const targetId = removed.sessions.find(
          (item: { name: string }) => item.name === "Desktop rename",
        ).id;
        const paths = resolveOmpDataPaths(app.getPath("userData"));
        const targetDirectories = [
          join(paths.sessionRoot, targetId),
          join(paths.hostAttachmentDirectory, targetId),
        ];
        for (const directory of targetDirectories) {
          await mkdir(directory, { recursive: true });
          await writeFile(
            join(directory, "owned-delete-check.txt"),
            "OWNED_DELETE_FIXTURE",
          );
        }
        const siblingDirectory = join(paths.sessionRoot, sessionId);
        await mkdir(siblingDirectory, { recursive: true });
        await writeFile(
          join(siblingDirectory, "retained-check.txt"),
          "RETAIN_SIBLING_FIXTURE",
        );
        stage = "archived-delete-archive-menu";
        await window.webContents.executeJavaScript(
          `document.querySelector('[data-testid="workspace-sidebar"] button[aria-haspopup="menu"][aria-label*="Desktop rename"]').click()`,
        );
        if (
          (await missingSelectors(window, ['[role="menu"] [role="menuitem"]']))
            .length
        )
          throw new Error("Original session archive menu did not open");
        await window.webContents.executeJavaScript(`(() => {
          const button = [...document.querySelectorAll('[role="menuitem"]')].find(item => /归档|Archive/.test(item.textContent ?? ''));
          if (!button) throw new Error('Original archive action is unavailable'); button.click();
        })()`);
        const rearchived = await window.webContents
          .executeJavaScript(`new Promise(resolve => {
          const check = async () => { const state = await window.bosagent.workspace({action:'list'});
            if (state.archivedSessions.some(item=>item.id===${JSON.stringify(targetId)})) return resolve(true); setTimeout(check,50); };
          void check(); setTimeout(()=>resolve(false),3000);
        })`);
        if (!rearchived)
          throw new Error(
            "Original archive action did not persist before permanent deletion",
          );
        await window.webContents.executeJavaScript(
          "window.location.hash = '/settings/archived'",
        );
        if (
          (
            await missingSelectors(window, [
              '[data-testid="settings-archived-page"] button[aria-label*="Desktop rename"]',
            ])
          ).length
        )
          throw new Error("Original archived delete button did not render");
        for (const action of ["cancel", "confirm"] as const) {
          stage = `archived-delete-${action}`;
          await window.webContents.executeJavaScript(
            `document.querySelector('[data-testid="settings-archived-page"] button[aria-label*="Desktop rename"]').click()`,
          );
          if (
            (await missingSelectors(window, ['[role="alertdialog"] button']))
              .length
          )
            throw new Error(
              "Permanent delete must open the original confirmation",
            );
          const before = await window.webContents.executeJavaScript(
            "window.bosagent.workspace({action:'list'})",
          );
          if (
            !before.archivedSessions.some(
              (item: { id: string }) => item.id === targetId,
            )
          )
            throw new Error("Archived session was removed before confirmation");
          for (const directory of targetDirectories)
            await stat(join(directory, "owned-delete-check.txt"));
          await window.webContents.executeJavaScript(`(() => {
            const button = [...document.querySelectorAll('[role="alertdialog"] button')].find(item => ${action === "cancel" ? "/^(取消|Cancel)$/" : "/^(永久删除|Delete permanently)$/"}.test(item.textContent?.trim() ?? ''));
            if (!button || button.disabled) throw new Error('Original delete dialog action is unavailable'); button.click();
          })()`);
          await window.webContents.executeJavaScript(
            "new Promise(resolve => { const check = () => { if (!document.querySelector('[role=alertdialog]')) return resolve(true); setTimeout(check,50); }; void check(); setTimeout(()=>resolve(false),3000); })",
          );
          if (action === "cancel") {
            const after = await window.webContents.executeJavaScript(
              "window.bosagent.workspace({action:'list'})",
            );
            if (
              !after.archivedSessions.some(
                (item: { id: string }) => item.id === targetId,
              )
            )
              throw new Error("Cancel removed the archived session");
            for (const directory of targetDirectories)
              await stat(join(directory, "owned-delete-check.txt"));
          }
        }
        const afterDeletion = await window.webContents
          .executeJavaScript(`new Promise(resolve => {
          const check = async () => { const state = await window.bosagent.workspace({action:'list'});
            if (!state.archivedSessions.some(item=>item.id===${JSON.stringify(targetId)})) return resolve(state); setTimeout(check,50); };
          void check(); setTimeout(()=>resolve(null),3000);
        })`);
        if (
          !afterDeletion?.sessions.some(
            (item: { id: string }) => item.id === sessionId,
          )
        )
          throw new Error("Permanent deletion lost another session");
        for (const directory of targetDirectories) {
          if (
            await stat(directory).catch((error) => {
              if (error.code === "ENOENT") return null;
              throw error;
            })
          )
            throw new Error("Permanent deletion retained its owned files");
        }
        if (
          (await readFile(
            join(siblingDirectory, "retained-check.txt"),
            "utf8",
          )) !== "RETAIN_SIBLING_FIXTURE"
        )
          throw new Error("Permanent deletion changed another session's files");
        await stat(project.cwd);
        await window.webContents.executeJavaScript("window.location.reload()");
        if (
          (
            await missingSelectors(window, [
              '[data-testid="settings-archived-page"]',
            ])
          ).length
        )
          throw new Error("Original archived page did not reload");
        const persisted = await window.webContents.executeJavaScript(
          "window.bosagent.workspace({action:'list'})",
        );
        if (
          [...persisted.sessions, ...persisted.archivedSessions].some(
            (item: { id: string }) => item.id === targetId,
          )
        )
          throw new Error("Permanent deletion was not persisted");
        process.stdout.write(
          "BOSAGENT_UI_PARITY_SCENARIO_OK archived-delete original-confirmation=required cancel=retained owned-files=removed sibling=retained reload=absent\n",
        );
        await window.webContents.executeJavaScript(
          "window.location.hash = '/'",
        );
        stage = "folder-pin";
        const folder = join(app.getPath("userData"), "pin-folder-fixture");
        await mkdir(folder);
        const folderWorkspace = await window.webContents.executeJavaScript(
          `window.bosagent.workspace({action:'addProject',cwd:${JSON.stringify(folder)}})`,
        );
        const canonicalFolder = folderWorkspace.projects.find(
          (cwd: string) => basename(cwd) === "pin-folder-fixture",
        );
        if (!canonicalFolder)
          throw new Error("Folder fixture did not register");
        const folderLoaded = new Promise<void>((resolve) =>
          window.webContents.once("did-finish-load", resolve),
        );
        window.webContents.reload();
        await folderLoaded;
        await exercisePin(window, "pin-folder-fixture", {
          kind: "folder",
          cwd: canonicalFolder,
        });
        process.stdout.write(
          "BOSAGENT_UI_PARITY_SCENARIO_OK pins session=reload-retained project=single-rename-editor folder=reload-retained unpin=saved\n",
        );
      }
      const workspaceMissing = await missingSelectors(window, [
        '[data-testid="workspace-root"]',
        '[data-testid="workspace-sidebar"]',
        '[data-testid="composer-permission"]',
      ]);
      if (workspaceMissing.length)
        failures.push(
          `original empty workspace missing: ${workspaceMissing.join(", ")}`,
        );
      if (
        await window.webContents.executeJavaScript(
          "!!document.querySelector('[data-testid=composer-mode], [data-testid=composer-expert], [data-testid=sidebar-experts]')",
        )
      )
        throw new Error("Retired mode or expert controls remain visible");
      const assetsLoaded = await window.webContents.executeJavaScript(
        "new Promise(resolve => {const deadline=Date.now()+3000;const check=()=>{const images=[...document.querySelectorAll('img[src*=\"assets/workspace/\"]')];if(images.length && images.every(img=>img.complete&&img.naturalWidth>0))return resolve(true);if(Date.now()>deadline)return resolve(false);setTimeout(check,50)};check()})",
      );
      if (!assetsLoaded) throw new Error("Figma workspace assets did not load");
      stage = "right-panel-layout";
      const rightPanelLayout = await window.webContents
        .executeJavaScript(`(() => {
        const layout = document.querySelector('[data-testid="workspace-page-layout"]');
        const primary = document.querySelector('.workspace-primary');
        if (!layout || !primary) return { ok: false, reason: 'workspace layout missing' };
        const existing = layout.querySelector('[data-testid="right-panel"]');
        const panel = existing ?? document.createElement('aside');
        let inserted = false;
        if (!existing) {
          panel.className = 'right-panel';
          panel.setAttribute('data-testid', 'right-panel-smoke-probe');
          panel.style.width = '359px';
          panel.style.height = '100%';
          layout.appendChild(panel);
          inserted = true;
        }
        const layoutRect = layout.getBoundingClientRect();
        const primaryRect = primary.getBoundingClientRect();
        const panelRect = panel.getBoundingClientRect();
        const direction = getComputedStyle(layout).flexDirection;
        if (inserted) panel.remove();
        return {
          ok: true,
          direction,
          actualPanel: Boolean(existing),
          layout: { x: layoutRect.x, y: layoutRect.y, width: layoutRect.width, height: layoutRect.height },
          primary: { right: primaryRect.right, y: primaryRect.y },
          panel: { x: panelRect.x, y: panelRect.y, width: panelRect.width, height: panelRect.height },
        };
      })()`);
      if (
        !rightPanelLayout.ok ||
        rightPanelLayout.direction !== "row" ||
        rightPanelLayout.panel.x + 1 < rightPanelLayout.primary.right ||
        Math.abs(rightPanelLayout.panel.y - rightPanelLayout.layout.y) > 1 ||
        rightPanelLayout.panel.height + 1 < rightPanelLayout.layout.height
      )
        throw new Error(
          "Right panel must stay beside the main workspace: " +
            JSON.stringify(rightPanelLayout),
        );
      process.stdout.write(
        "BOSAGENT_UI_LAYOUT_OK right-panel=horizontal " +
          JSON.stringify(rightPanelLayout) +
          "\n",
      );
      if (
        process.env.BOSAGENT_UI_REFERENCE === "1" &&
        profile === "workspace"
      ) {
        stage = "reference-fixture";
        window.setContentSize(1440, 920);
        await window.webContents.executeJavaScript(`(async () => {
          await window.bosagent.workspace({action:'setLocale',locale:'en-US'});
          for (const name of ['GameApp','BosAgent']) {
            let state=await window.bosagent.workspace({action:'createProject',name});
            const project=state.namedProjects.find(item=>item.name===name);
            await window.bosagent.workspace({action:'setPinned',target:{kind:'project',projectId:project.id},pinned:true});
            if(name==='GameApp') for(const title of ['Review the navigation','Design a game home page']) {
              state=await window.bosagent.workspace({action:'create',cwd:null,projectId:project.id});
              await window.bosagent.workspace({action:'rename',sessionId:state.current.summary.id,name:title});
            }
          }
          const state=await window.bosagent.workspace({action:'create',cwd:null});
          await window.bosagent.workspace({action:'rename',sessionId:state.current.summary.id,name:'BosAgent'});
        })()`);
        const loaded = new Promise<void>((resolve) =>
          window.webContents.once("did-finish-load", resolve),
        );
        window.webContents.reload();
        await loaded;
        if (
          (await missingSelectors(window, ["[data-testid=workspace-sidebar]"]))
            .length
        )
          throw new Error("Reference workspace did not load");
        await window.webContents.executeJavaScript(
          "[...document.querySelectorAll('.workspace-navigation button')].find(button=>button.textContent.includes('New Task')).click()",
        );
        if (
          (await missingSelectors(window, ["[data-testid=quick-start]"])).length
        )
          throw new Error("Reference suggested prompts did not render");
        await window.webContents.executeJavaScript("document.fonts.ready");
        const assetGeometry = await window.webContents.executeJavaScript(
          `(() => [...document.querySelectorAll('img[src*="assets/workspace/"]')].map(image=>{const box=image.getBoundingClientRect();return {name:image.getAttribute('src').split('/').pop(),width:box.width,height:box.height,expectedWidth:Number(image.getAttribute('width')),expectedHeight:Number(image.getAttribute('height')),loaded:image.complete&&image.naturalWidth>0};}))()`,
        );
        if (
          assetGeometry.some(
            (image: {
              width: number;
              height: number;
              expectedWidth: number;
              expectedHeight: number;
              loaded: boolean;
            }) =>
              !image.loaded ||
              Math.abs(image.width - image.expectedWidth) > 0.05 ||
              Math.abs(image.height - image.expectedHeight) > 0.05,
          )
        )
          throw new Error(
            "Original Figma asset geometry differs: " +
              JSON.stringify(assetGeometry),
          );
        process.stdout.write(
          "BOSAGENT_UI_REFERENCE_ASSETS " +
            JSON.stringify(assetGeometry) +
            "\n",
        );
        const metrics = await window.webContents.executeJavaScript(`(() => {
          const read=selector=>{const element=document.querySelector(selector),rect=element.getBoundingClientRect(),style=getComputedStyle(element);return {x:rect.x,y:rect.y,width:rect.width,height:rect.height,font:style.fontFamily,size:style.fontSize,weight:style.fontWeight};};
          return {viewport:[innerWidth,innerHeight],sidebar:read('[data-testid=workspace-sidebar]'),mode:read('.workspace-mode-switch'),folder:read('.workspace-project-row strong'),session:read('.workspace-session-row > button'),composer:read('[data-testid=composer-drop-zone]'),mobile:read('[data-testid=sidebar-promotion-connect]'),suggestion:read('[data-testid=quick-start] button'),fontLoaded:document.fonts.check('14px Inter')};
        })()`);
        if (
          metrics.viewport[0] !== 1440 ||
          metrics.viewport[1] !== 920 ||
          metrics.sidebar.width !== 270 ||
          metrics.mode.height !== 38 ||
          metrics.folder.x !== 44 ||
          metrics.folder.y !== 254 ||
          metrics.folder.size !== "14px" ||
          metrics.folder.weight !== "400" ||
          !metrics.folder.font.includes("Inter") ||
          metrics.session.y !== 279 ||
          metrics.session.height !== 30 ||
          metrics.session.weight !== "400" ||
          metrics.composer.x !== 439 ||
          metrics.composer.y !== 498 ||
          metrics.composer.width !== 832 ||
          metrics.composer.height !== 152 ||
          metrics.suggestion.height !== 38 ||
          !metrics.fontLoaded
        )
          throw new Error(
            "Reference geometry or typography differs: " +
              JSON.stringify(metrics),
          );
        process.stdout.write(
          "BOSAGENT_UI_REFERENCE_METRICS " + JSON.stringify(metrics) + "\n",
        );
      }
      await captureUi(window, `workspace-${profile}`);
      stage = "sidebar-collapse";
      await window.webContents.executeJavaScript(
        "document.querySelector('.workspace-titlebar button').click()",
      );
      if (
        (await missingSelectors(window, ["[data-testid=sidebar-open]"])).length
      )
        throw new Error(
          "Collapsed empty workspace must keep a restore control",
        );
      await window.webContents.executeJavaScript(
        "document.querySelector('[data-testid=sidebar-open]').click()",
      );
      if (
        (await missingSelectors(window, ["[data-testid=workspace-sidebar]"]))
          .length
      )
        throw new Error("Sidebar restore did not reopen the sidebar");
      stage = "sidebar-search";
      const searchFixture = await window.webContents.executeJavaScript(
        "window.bosagent.workspace({ action: 'create', cwd: null })",
        true,
      );
      const searchSessionId = searchFixture.createdSessionId ?? searchFixture.current?.summary.id;
      if (!searchSessionId) throw new Error("Search fixture session was not created");
      const searchPaths = resolveOmpDataPaths(app.getPath("userData"));
      const searchDirectory = join(searchPaths.sessionRoot, searchSessionId);
      const searchNeedle = "quartz-orbit-73";
      const userAt = new Date().toISOString();
      const assistantAt = new Date(Date.now() + 1).toISOString();
      await mkdir(searchDirectory, { recursive: true });
      await writeFile(
        join(searchDirectory, "2026-10-16T00-00-00-000Z_search-smoke.jsonl"),
        [
          { type: "session", id: `runtime-${searchSessionId}`, version: 3 },
          { type: "message", id: `user-${searchSessionId}`, parentId: null, timestamp: userAt, message: { role: "user", content: "Bosagent search smoke fixture" } },
          { type: "message", id: `assistant-${searchSessionId}`, parentId: `user-${searchSessionId}`, timestamp: assistantAt, message: { role: "assistant", content: [{ type: "text", text: `Searchable message ${searchNeedle}` }] } },
        ].map((entry) => JSON.stringify(entry)).join("\n") + "\n",
      );
      await window.webContents.executeJavaScript(
        `window.bosagent.workspace({action:'preview',sessionId:${JSON.stringify(searchSessionId)},entryId:null})`,
        true,
      );
      await window.webContents.executeJavaScript(
        "window.bosagent.workspace({ action: 'list' })",
        true,
      );
      await window.webContents.executeJavaScript(
        "document.querySelector('[data-testid=sidebar-search]').click()",
      );
      const searchDialogReady = await window.webContents.executeJavaScript(
        "new Promise(resolve=>{const deadline=Date.now()+3000;const check=()=>{const dialog=document.querySelector('[data-testid=conversation-search-dialog]'),icons=[...dialog?.querySelectorAll('.conversation-search-icon')??[]];if(dialog?.open&&!!dialog.querySelector('.conversation-search-result')&&icons.length>=2&&icons.every(icon=>getComputedStyle(icon).maskImage!=='none'&&icon.getBoundingClientRect().width>0))return resolve(true);if(Date.now()>deadline)return resolve(false);setTimeout(check,50);};check();})",
      );
      if (!searchDialogReady) throw new Error("Conversation search Figma icons did not load");
      const searchDialogMetrics = await window.webContents.executeJavaScript(`(() => {
        const dialog=document.querySelector('[data-testid=conversation-search-dialog]');
        const rect=dialog?.getBoundingClientRect();
        const searchIcon=dialog?.querySelector('.conversation-search-icon-leading');
        const result=dialog?.querySelector('.conversation-search-result');
        const resultIcon=result?.querySelector('.conversation-search-icon-result');
        return {open:dialog?.open,width:rect?.width,height:rect?.height,placeholder:dialog?.querySelector('input')?.placeholder,footer:dialog?.querySelector('.conversation-search-scope')?.textContent,heading:dialog?.querySelector('.conversation-search-list-heading')?.textContent,result:result?.textContent,searchIcon:searchIcon&&{width:searchIcon.getBoundingClientRect().width,height:searchIcon.getBoundingClientRect().height,mask:getComputedStyle(searchIcon).maskImage},resultIcon:resultIcon&&{width:resultIcon.getBoundingClientRect().width,height:resultIcon.getBoundingClientRect().height,mask:getComputedStyle(resultIcon).maskImage}};
      })()`);
      if (
        searchDialogMetrics.open !== true ||
        searchDialogMetrics.width !== 640 ||
        searchDialogMetrics.height !== 480 ||
        !["Search conversations...", "搜索会话或消息…"].includes(searchDialogMetrics.placeholder) ||
        !["Work & Chat", "工作与聊天"].some((label) => String(searchDialogMetrics.footer).includes(label)) ||
        !["Recent conversations", "最近会话"].includes(searchDialogMetrics.heading) ||
        !String(searchDialogMetrics.result).includes("Bosagent search smoke fixture") ||
        String(searchDialogMetrics.result).includes("sessionList.") ||
        searchDialogMetrics.searchIcon?.width !== 20 ||
        searchDialogMetrics.searchIcon?.height !== 20 ||
        !searchDialogMetrics.searchIcon?.mask?.includes("url(") ||
        searchDialogMetrics.resultIcon?.width !== 16 ||
        searchDialogMetrics.resultIcon?.height !== 16 ||
        !searchDialogMetrics.resultIcon?.mask?.includes("url(")
      )
        throw new Error(
          "Conversation search dialog differs from the Figma surface: " +
            JSON.stringify(searchDialogMetrics),
        );
      await window.webContents.executeJavaScript(
        `(() => { const input=document.querySelector('[data-testid=conversation-search-dialog] input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(searchNeedle)});input.dispatchEvent(new Event('input',{bubbles:true})); })()`,
      );
      const searched = await window.webContents.executeJavaScript(
        `new Promise(resolve=>{const deadline=Date.now()+5000;const check=()=>{const row=document.querySelector('.conversation-search-result');if(row?.textContent?.includes('Bosagent search smoke fixture'))return resolve(true);if(Date.now()>deadline)return resolve(false);setTimeout(check,50);};check();})`,
      );
      if (!searched)
        throw new Error("Conversation message search should find a phrase in the assistant history");
      await window.webContents.executeJavaScript(
        "document.querySelector('[data-testid=conversation-search-dialog] input').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))",
      );
      const openedSearchResult = await window.webContents.executeJavaScript(
        `new Promise(resolve=>{const deadline=Date.now()+3000;const check=async()=>{if(!document.querySelector('[data-testid=conversation-search-dialog]')){const state=await window.bosagent.workspace({action:'list'});return resolve(state.current?.summary.id===${JSON.stringify(searchSessionId)}&&state.current.tree.some(entry=>entry.text.includes(${JSON.stringify(searchNeedle)})));}if(Date.now()>deadline)return resolve(false);setTimeout(check,50);};void check();})`,
      );
      if (!openedSearchResult)
        throw new Error("Enter must open the conversation containing the matched message");
      await window.webContents.executeJavaScript(
        `window.bosagent.workspace({action:'archive',sessionId:${JSON.stringify(searchSessionId)}}).then(()=>window.bosagent.workspace({action:'deleteArchived',sessionId:${JSON.stringify(searchSessionId)}}))`,
        true,
      );
      // Creation emits a workspaceChanged event and refreshes the Renderer
      // snapshot after the fixture was permanently removed above.
      const cleanupSnapshot = await window.webContents.executeJavaScript(
        "window.bosagent.workspace({action:'create',cwd:null})",
        true,
      );
      if (cleanupSnapshot.sessions.some((session: { id: string }) => session.id === searchSessionId))
        throw new Error("Deleted search fixture remained in the workspace snapshot");
      const fixtureRemoved = await window.webContents.executeJavaScript(
        `new Promise(resolve=>{const deadline=Date.now()+3000;const check=()=>{if(![...document.querySelectorAll('.workspace-session-row')].some(row=>row.textContent?.includes("Bosagent search smoke fixture")))return resolve(true);if(Date.now()>deadline)return resolve(false);setTimeout(check,50);};check();})`,
      );
      if (!fixtureRemoved) throw new Error("Search fixture remained visible after deletion");
      await window.webContents.executeJavaScript(
        "document.querySelector('[data-testid=sidebar-search]').click()",
      );
      const emptyRecent = await window.webContents.executeJavaScript(
        "new Promise(resolve=>{const deadline=Date.now()+3000;const check=()=>{const state=document.querySelector('.conversation-search-state')?.textContent??'';if(['No conversations yet','还没有会话'].some(label=>state.includes(label)))return resolve(true);if(Date.now()>deadline)return resolve(false);setTimeout(check,50);};check();})",
      );
      if (!emptyRecent) throw new Error("Recent conversation list did not update after removing the fixture");
      await window.webContents.executeJavaScript(
        "document.querySelector('[data-testid=conversation-search-dialog] input').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))",
      );
      const searchClosed = await window.webContents.executeJavaScript(
        "new Promise(resolve=>requestAnimationFrame(()=>resolve(!document.querySelector('[data-testid=conversation-search-dialog]'))))",
      );
      if (!searchClosed)
        throw new Error("Escape must close the conversation search dialog");
      stage = "workspace-mode-and-mobile-navigation";
      await exerciseWorkspaceModeTransition(window, "chat");
      if (
        (
          await missingSelectors(window, [
            "[data-testid=chat-page]",
            "[data-testid=workspace-mode-chat][aria-pressed=true]",
          ])
        ).length
      )
        throw new Error("Chat selection must show the independent chat page");
      await exerciseWorkspaceModeTransition(window, "work");
      if (
        (
          await missingSelectors(window, [
            "[data-testid=composer-permission]",
            "[data-testid=workspace-mode-work][aria-pressed=true]",
          ])
        ).length
      )
        throw new Error("Work selection must restore the composer");
      await window.webContents.executeJavaScript(
        "document.querySelector('[data-testid=sidebar-promotion-connect]').click()",
      );
      if (
        (await missingSelectors(window, ["[data-testid=connect-phone-dialog]"]))
          .length
      )
        throw new Error("Sidebar Connect phone must open its dialog");
      await window.webContents.executeJavaScript(
        "document.querySelector('[data-testid=connect-phone-dialog] .connect-phone-close').click()",
      );
      if (
        (await missingSelectors(window, ["[data-testid=workspace-sidebar]"]))
          .length
      )
        throw new Error("Workspace did not return after Mobile Binding");
      process.stdout.write(
        "BOSAGENT_UI_PARITY_SCENARIO_OK mode Work=restored Chat=placeholder sidebar-ConnectPhone=modal search=Figma-modal-message-match-keyboard-open-Escape collapse=restored\n",
      );
      const emptyState: unknown = await window.webContents.executeJavaScript(
        "document.body.textContent?.includes('Step away. Stay in control') && ['配置模型与凭据', 'Configure models & credentials'].some(text => document.body.textContent?.includes(text))",
        true,
      );
      if (profile === "workspace" && emptyState !== true)
        failures.push(
          "original empty workspace and model setup prompt missing",
        );
      await window.webContents.executeJavaScript(
        "window.location.hash = '/settings/general'",
        true,
      );
      const settingsMissing = await missingSelectors(window, [
        '[data-testid="settings-root"]',
      ]);
      if (settingsMissing.length)
        failures.push(
          `original settings screen missing: ${settingsMissing.join(", ")}`,
        );
      if (profile === "workspace") {
        stage = "original-general-preferences";
        for (const [selector, index, property, value] of [
          ["settings-theme", 0, "theme", "light"],
          ["settings-theme", 1, "theme", "dark"],
          ["settings-theme", 2, "theme", "system"],
          ["settings-locale", 2, "locale", "en-US"],
          ["settings-locale", 1, "locale", "zh-CN"],
          ["settings-link-open", 1, "linkOpenTarget", "external"],
        ] as const) {
          if (
            (
              await missingSelectors(window, [
                `[data-testid="${selector}"] [role="radio"]:not(:disabled)`,
              ])
            ).length
          )
            throw new Error("Original preference control is unavailable");
          await window.webContents.executeJavaScript(
            `document.querySelectorAll('[data-testid="${selector}"] [role="radio"]')[${index}].click()`,
          );
          const saved = await window.webContents
            .executeJavaScript(`new Promise(resolve => {
            const deadline = Date.now()+3000; const check = async () => {
              const state = await window.bosagent.workspace({action:'list'});
              if (state[${JSON.stringify(property)}] === ${JSON.stringify(value)} && document.querySelectorAll('[data-testid="${selector}"] [role="radio"]')[${index}]?.getAttribute('aria-checked') === 'true') return resolve(true);
              if (Date.now()>deadline) return resolve(false); setTimeout(check,50);
            }; void check(); })`);
          if (!saved)
            throw new Error("Original preference did not persist and render");
          if (property === "theme") {
            if (nativeTheme.themeSource !== value)
              throw new Error(`Theme ${value} did not reach the native window`);
            if (value !== "system") {
              const background =
                value === "light" ? "rgb(255, 255, 255)" : "rgb(34, 34, 34)";
              const painted = await window.webContents
                .executeJavaScript(`new Promise(resolve => {
                const deadline = Date.now() + 3000;
                const check = () => {
                  const root = document.querySelector('[data-testid="settings-root"]');
                  if (document.documentElement.dataset.theme === ${JSON.stringify(value)} && root && getComputedStyle(root).backgroundColor === ${JSON.stringify(background)}) return resolve(true);
                  if (Date.now() > deadline) return resolve(false);
                  setTimeout(check, 50);
                };
                check();
              })`);
              if (!painted)
                throw new Error(
                  `Theme ${value} did not repaint the settings page`,
                );
            }
          }
          if (property === "locale") {
            const expected = value === "en-US" ? "General" : "通用";
            if (
              !(await window.webContents.executeJavaScript(
                `document.querySelector('[data-testid="settings-category-title"]')?.textContent?.includes(${JSON.stringify(expected)})`,
              ))
            )
              throw new Error(
                "Original locale change did not translate the settings page",
              );
          }
        }
        const loaded = new Promise<void>((resolve) =>
          window.webContents.once("did-finish-load", resolve),
        );
        window.webContents.reload();
        await loaded;
        if (
          (
            await missingSelectors(window, [
              '[data-testid="settings-theme"]',
              '[data-testid="settings-locale"]',
              '[data-testid="settings-link-open"]',
            ])
          ).length
        )
          throw new Error("Original preferences did not reload");
        const restored = await window.webContents.executeJavaScript(
          "window.bosagent.workspace({action:'list'})",
        );
        if (
          restored.theme !== "system" ||
          restored.locale !== "zh-CN" ||
          restored.linkOpenTarget !== "external"
        )
          throw new Error("Original preference state was lost after reload");
        process.stdout.write(
          "BOSAGENT_UI_PARITY_SCENARIO_OK original-preferences themes=three locales=zh-en-rendered link-target=saved reload=retained browser-opening=unverified\n",
        );
        stage = "designed-ai-connections";
        await window.webContents.executeJavaScript(
          "window.location.hash = '/settings/api'",
          true,
        );
        if (
          (
            await missingSelectors(window, [
              '[data-testid="auth-page"]',
              '[data-testid="connection-add"]',
            ])
          ).length
        )
          throw new Error("Model connection settings did not render");
        await window.webContents.executeJavaScript(
          "document.querySelector('[data-testid=connection-add]').click()",
        );
        if (
          (
            await missingSelectors(window, [
              '[data-testid="connection-editor"]',
              '[data-testid="segment-authorize"]',
              '[data-testid="segment-manual"]',
            ])
          ).length
        )
          throw new Error("Shared connection editor did not render");
        await window.webContents.executeJavaScript(
          "document.querySelector('[data-testid=segment-manual]').click()",
        );
        if (
          (
            await missingSelectors(window, [
              "#relay-api-key",
              "#relay-base-url",
              "#relay-model-id",
            ])
          ).length
        )
          throw new Error("Relay connection editor did not render");
        await window.webContents.executeJavaScript(
          "document.querySelector('[data-testid=connection-editor-close]').click()",
        );
        await captureUi(window, "settings-model-connections");
        stage = "designed-mobile-binding-settings";
        await window.webContents.executeJavaScript(
          "(() => {const button=[...document.querySelectorAll('[data-testid=settings-root] aside button')].find(item=>/Mobile Binding/i.test(item.textContent||''));if(!button)throw new Error('Mobile Binding settings menu is unavailable');button.click()})()",
        );
        if (
          (
            await missingSelectors(window, [
              '[data-testid="mobile-binding-settings-page"]',
              '[data-testid="mobile-binding-add-device"]',
            ])
          ).length
        )
          throw new Error("Mobile Binding settings page did not render");
        const mobileSettingsAssets = await window.webContents.executeJavaScript(
          "new Promise(resolve=>{const deadline=Date.now()+3000;const check=()=>{const images=[...document.querySelectorAll('[data-testid=mobile-binding-settings-page] img')];const dots=document.querySelectorAll('[data-testid=mobile-binding-settings-page] .mobile-binding-device-link > span');const connected=document.querySelector('[data-testid=mobile-binding-connected-device]');const done=images.length===5&&dots.length===3&&!!connected&&images.every(image=>image.complete&&image.naturalWidth>0);if(done||Date.now()>deadline)return resolve({done,images:images.length,dots:dots.length,connected:!!connected});setTimeout(check,50)};check()})",
        );
        if (
          !mobileSettingsAssets.done ||
          mobileSettingsAssets.images !== 5 ||
          mobileSettingsAssets.dots !== 3 ||
          !mobileSettingsAssets.connected
        )
          throw new Error(
            `Mobile Binding settings assets did not render: ${JSON.stringify(mobileSettingsAssets)}`,
          );
        await window.webContents.executeJavaScript(
          "document.querySelector('[data-testid=mobile-binding-connected-device] .mobile-binding-device-action')?.click()",
        );
        if (
          (
            await missingSelectors(window, [
              '[data-testid="mobile-binding-unbind-dialog"]',
              '[data-testid="mobile-binding-unbind-confirm"]',
              '[data-testid="mobile-binding-unbind-close"]',
            ])
          ).length
        )
          throw new Error("Mobile Binding unbind confirmation did not open");
        await window.webContents.executeJavaScript(
          "document.querySelector('[data-testid=mobile-binding-unbind-close]')?.click()",
        );
        const closedUnbindState = await window.webContents.executeJavaScript(
          "(()=>{const dialog=document.querySelector('[data-testid=mobile-binding-unbind-dialog]');return {open:dialog?.getAttribute('data-open')??null,connected:!!document.querySelector('[data-testid=mobile-binding-connected-device]')}})()",
        );
        if (closedUnbindState.open === "true" || !closedUnbindState.connected)
          throw new Error("Mobile Binding close button did not dismiss safely");
        await window.webContents.executeJavaScript(
          "document.querySelector('[data-testid=mobile-binding-connected-device] .mobile-binding-device-action')?.click()",
        );
        if (
          (
            await missingSelectors(window, [
              '[data-testid="mobile-binding-unbind-dialog"]',
              '[data-testid="mobile-binding-unbind-confirm"]',
            ])
          ).length
        )
          throw new Error("Mobile Binding unbind confirmation did not reopen");
        await window.webContents.executeJavaScript(
          "document.querySelector('[data-testid=mobile-binding-unbind-confirm]')?.click()",
        );
        if (
          (
            await missingSelectors(window, [
              '[data-testid="mobile-binding-connected-device"]',
              '[data-testid="mobile-binding-unbind-dialog"]',
            ])
          ).length === 0
        )
          throw new Error(
            "Mobile Binding unbind confirmation did not remove the preview device",
          );
        stage = "designed-settings-close";
        await window.webContents.executeJavaScript(
          "(() => {const button=[...document.querySelectorAll('[data-testid=settings-root] aside button')].find(item=>/返回应用|Back to app/i.test(item.textContent));if(!button)throw new Error('Settings return control is unavailable');button.click()})()",
        );
        if (
          (await missingSelectors(window, ['[data-testid="workspace-root"]']))
            .length
        )
          throw new Error("Settings close did not return to the workspace");
      }
    }
    if (profile !== "welcome") {
      await window.webContents.executeJavaScript(
        "window.location.hash = '/'",
      );
      if (
        (await missingSelectors(window, ['[data-testid="sidebar-promotion-connect"]'])).length
      )
        throw new Error("Workspace Connect phone button is missing");
      await window.webContents.executeJavaScript(
        "document.querySelector('[data-testid=sidebar-promotion-connect]').click()",
      );
      if ((await missingSelectors(window, ["[data-testid=connect-phone-dialog]", "[data-testid=workspace-root]"])).length)
        throw new Error("Connect phone dialog did not overlay the workspace");
      await captureUi(window, "connect-phone");
    }
    if (failures.length) throw new Error(failures.join("; "));
    process.stdout.write(`BOSAGENT_UI_PARITY_SMOKE_OK: ${profile}\n`);
    app.exit(0);
  } catch (error) {
    process.stderr.write(
      `BOSAGENT_UI_PARITY_SMOKE_FAILED: ${profile} stage=${stage}: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    app.exit(1);
  }
}

async function runProjectFilesSmoke(window: BrowserWindow): Promise<void> {
  await window.webContents.executeJavaScript("window.bosagent.workspace({action:'setOnboarding',onboarding:{completed:true,step:'done'}})");
  // The repository targets ES2022, before Promise.withResolvers typings.
  const loaded = new Promise<void>((resolve) => window.webContents.once("did-finish-load", resolve));
  window.webContents.reload();
  await loaded;
  if ((await missingSelectors(window, ['[data-testid="workspace-sidebar"]'])).length)
    throw new Error("File smoke workspace did not load");
  await window.webContents.executeJavaScript(`(() => {
    const button = [...document.querySelectorAll('[data-testid="workspace-sidebar"] button')].find(item => /新建项目|New project/i.test(item.getAttribute('aria-label') ?? ''));
    if (!button) throw new Error('New project control missing');
    button.click();
  })()`);
  if ((await missingSelectors(window, ['[data-testid="create-project-dialog"]'])).length)
    throw new Error("File smoke project dialog did not open");
  await window.webContents.executeJavaScript(`(() => {
    const dialog = document.querySelector('[data-testid="create-project-dialog"]');
    const button = [...dialog.querySelectorAll('button')].find(item => /添加|Add/i.test(item.textContent ?? ''));
    if (!button) throw new Error('Directory selection control missing');
    button.click();
  })()`);
  const selected = await window.webContents.executeJavaScript(`new Promise(resolve => {
    const check = () => { if (document.querySelector('[data-testid="create-project-dialog"]')?.textContent.includes('file-query-project')) return resolve(true); setTimeout(check,50); };
    check(); setTimeout(()=>resolve(false),5000);
  })`);
  if (!selected) throw new Error("Real chooseDirectory bridge did not populate directory");
  await window.webContents.executeJavaScript(`(() => {
    const dialog = document.querySelector('[data-testid="create-project-dialog"]');
    const button = [...dialog.querySelectorAll('button')].find(item => /创建项目|Create project/i.test(item.textContent ?? ''));
    if (!button) throw new Error('Create project submit missing');
    button.click();
  })()`);
  const draft = await window.webContents.executeJavaScript(`new Promise(resolve => {
    const check = () => {
      const button = [...document.querySelectorAll('[data-testid="workspace-sidebar"] button[title]')].find(item => /file-query-project$/.test(item.getAttribute('title') ?? ''));
      if (button) { button.click(); return resolve(true); } setTimeout(check,50);
    }; check(); setTimeout(()=>resolve(false),5000);
  })`);
  if (!draft) throw new Error("Directory-bound draft control missing");
  window.setSize(1400, 900);
  if ((await missingSelectors(window, ['[data-testid="tree-toggle"]'])).length)
    throw new Error("File panel toggle missing");
  await window.webContents.executeJavaScript("document.querySelector('[data-testid=\"tree-toggle\"]').click()");
  const fileOpened = await window.webContents.executeJavaScript(`new Promise(resolve => {
    const check = () => { const button = [...document.querySelectorAll('.right-panel-quick-actions button')].find(item=>item.textContent.trim()==='File');
      if(button){button.click();return resolve(true);} setTimeout(check,50); }; check();setTimeout(()=>resolve(false),5000);
  })`);
  if (!fileOpened) throw new Error("Production File action missing");
  const visible = await window.webContents.executeJavaScript(`new Promise(resolve => {
    const check = () => { if(document.querySelector('.right-panel')?.textContent.includes('real-ipc-file.txt'))return resolve(true);setTimeout(check,50); };check();setTimeout(()=>resolve(false),5000);
  })`);
  if (!visible) throw new Error("Production File UI did not render real Main/preload filesystem result");
  await window.webContents.executeJavaScript("document.querySelector('.fw-tree-row[title=\"nested-folder\"]')?.click()");
  const nestedVisible = await window.webContents.executeJavaScript(`new Promise(resolve => {
    const check = () => { if(document.querySelector('.fw-tree-row[title="nested-folder/real-ipc-nested-file.txt"]'))return resolve(true);setTimeout(check,50); };check();setTimeout(()=>resolve(false),5000);
  })`);
  if (!nestedVisible) {
    const state = await window.webContents.executeJavaScript(`(() => ({
      rows: [...document.querySelectorAll('.fw-tree-row')].map(item => item.getAttribute('title')),
      breadcrumb: document.querySelector('.fw-breadcrumb')?.textContent,
      error: document.querySelector('.fw-tree [role=alert]')?.textContent,
      loading: document.querySelector('.fw-tree [role=status]')?.textContent,
    }))()`);
    throw new Error(`Production File UI did not open a nested folder: ${JSON.stringify(state)}`);
  }
  await window.webContents.executeJavaScript("document.querySelector('.fw-tree-row[title=\"nested-folder/real-ipc-nested-file.txt\"]')?.click()");
  const nestedPreview = await window.webContents.executeJavaScript(`new Promise(resolve => {
    const check = () => { if(document.querySelector('.fw-document .cm-content')?.textContent.includes('Nested Main/preload filesystem fixture'))return resolve(true);setTimeout(check,50); };check();setTimeout(()=>resolve(false),5000);
  })`);
  if (!nestedPreview) {
    const state = await window.webContents.executeJavaScript(`(() => ({
      text: document.querySelector('.fw-document')?.textContent,
      alert: document.querySelector('.fw-document [role=alert]')?.textContent,
      status: document.querySelector('.fw-document [role=status]')?.textContent,
      path: document.querySelector('.fw-breadcrumb')?.textContent,
    }))()`);
    throw new Error(`Production File UI did not preview a nested file: ${JSON.stringify(state)}`);
  }
  await window.webContents.executeJavaScript("document.querySelector('.right-panel-tabs button[aria-label=\"关闭 nested-folder/real-ipc-nested-file.txt\"]')?.click()");
  const directoryRetained = await window.webContents.executeJavaScript(`new Promise(resolve => {
    const check = () => {
      const expanded = document.querySelector('.fw-tree-row[title="nested-folder"]')?.closest('[role=treeitem]')?.getAttribute('aria-expanded') === 'true';
      const nestedFile = document.querySelector('.fw-tree-row[title="nested-folder/real-ipc-nested-file.txt"]');
      if (expanded && nestedFile && !document.querySelector('.fw-document')) return resolve(true);
      setTimeout(check,50);
    }; check(); setTimeout(()=>resolve(false),5000);
  })`);
  if (!directoryRetained) throw new Error("Closing a preview did not retain the selected File directory");
  await window.webContents.executeJavaScript(`(() => {
    const primary = document.querySelector('.workspace-primary');
    const chatStage = primary?.querySelector('.workspace-chat-stage');
    if (!primary || !chatStage) throw new Error('Workspace title-bar layout is unavailable');
    const titleBar = document.createElement('div');
    titleBar.dataset.testid = 'smoke-session-titlebar-space';
    titleBar.style.flex = '0 0 40px';
    titleBar.style.height = '40px';
    primary.insertBefore(titleBar, chatStage);
  })()`);
  const resizePoint = await window.webContents.executeJavaScript(`(() => {
    const resizer = document.querySelector('[data-testid="tree-resizer"]');
    const layout = document.querySelector('[data-testid="workspace-page-layout"]');
    if (!resizer || !layout) return null;
    const rect = resizer.getBoundingClientRect();
    const layoutRect = layout.getBoundingClientRect();
    const x = Math.round(rect.left - 4);
    const y = Math.round(rect.top + rect.height / 2);
    return {
      before: Number(resizer.getAttribute('aria-valuenow')),
      x,
      y,
      top: rect.top,
      layoutTop: layoutRect.top,
      height: rect.height,
      layoutHeight: layoutRect.height,
      topHitResizer: document.elementFromPoint(x, Math.round(layoutRect.top + 2))?.closest('[data-testid="tree-resizer"]') === resizer,
      hitResizer: document.elementFromPoint(x, y)?.closest('[data-testid="tree-resizer"]') === resizer,
    };
  })()`);
  if (
    !resizePoint ||
    resizePoint.height < 100 ||
    Math.abs(resizePoint.top - resizePoint.layoutTop) > 1 ||
    resizePoint.height < resizePoint.layoutHeight - 1 ||
    !resizePoint.topHitResizer ||
    !resizePoint.hitResizer
  )
    throw new Error(`Docked right panel resize handle does not span the workspace from the top: ${JSON.stringify(resizePoint)}`);
  window.webContents.sendInputEvent({
    type: "mouseDown",
    button: "left",
    clickCount: 1,
    x: resizePoint.x,
    y: resizePoint.y,
  });
  window.webContents.sendInputEvent({
    type: "mouseMove",
    x: resizePoint.x - 48,
    y: resizePoint.y,
    movementX: -48,
    movementY: 0,
  });
  window.webContents.sendInputEvent({
    type: "mouseUp",
    button: "left",
    clickCount: 1,
    x: resizePoint.x - 48,
    y: resizePoint.y,
  });
  const resized = await window.webContents.executeJavaScript(`new Promise(resolve => {
    const check = () => {
      const value = Number(document.querySelector('[data-testid="tree-resizer"]')?.getAttribute('aria-valuenow'));
      if (value > ${resizePoint.before}) return resolve(true);
      setTimeout(check, 25);
    };
    check();
    setTimeout(() => resolve(false), 1000);
  })`);
  if (!resized) {
    const value = await window.webContents.executeJavaScript(
      `document.querySelector('[data-testid="tree-resizer"]')?.getAttribute('aria-valuenow')`,
    );
    throw new Error(`Right panel did not resize from the expanded drag hit area: ${JSON.stringify({ resizePoint, value })}`);
  }
  process.stdout.write("BOSAGENT_PROJECT_FILES_SMOKE_OK draft directory-selection real-main preload filesystem production-file-ui right-panel-resizer=expanded-hit-area\n");
}
