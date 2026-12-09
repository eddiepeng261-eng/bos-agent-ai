import { BrowserWindow } from "electron";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runMemorySettingsSmoke } from "./memory-settings-smoke-test";

/** Isolated profile only; index.ts supplies a disposable userData root. */
export async function runSettingsSmoke(window: BrowserWindow): Promise<void> {
  const js = <T = unknown>(source: string): Promise<T> =>
    window.webContents.executeJavaScript(source, true);
  async function wait(source: string) {
    const deadline = Date.now() + 12_000;
    while (!(await js(source))) {
      if (Date.now() > deadline)
        throw new Error(`Settings smoke timed out: ${source}`);
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
  }
  async function click(selector: string) {
    await wait(
      `!!document.querySelector(${JSON.stringify(selector)}) && !document.querySelector(${JSON.stringify(selector)}).disabled`,
    );
    await js(`document.querySelector(${JSON.stringify(selector)}).click()`);
  }
  async function route(category: string) {
    process.stdout.write(`BOSAGENT_SETTINGS_ROUTE ${category}\n`);
    await js(`location.hash=${JSON.stringify(`/settings/${category}`)}`);
    await wait(
      `!!document.querySelector('[data-testid="settings-root"]') && location.hash===${JSON.stringify(`#/settings/${category}`)}`,
    );
    await wait(
      "document.querySelector('.settings-content h1')?.textContent?.trim().length > 0",
    );
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  async function capture(name: string) {
    await js(
      "document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))",
    );
    await js(
      "Promise.race([Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))), new Promise(resolve => setTimeout(resolve, 600))])",
    );
    const directory = process.env.BOSAGENT_UI_SCREENSHOTS_DIR;
    if (directory) {
      await mkdir(directory, { recursive: true });
      await writeFile(
        join(directory, `${name}.png`),
        (await window.webContents.capturePage()).toPNG(),
      );
    }
  }
  async function checkOnboardingReplay() {
    await route("first-task-guide");
    const guide = '[data-testid="first-task-guide"]';
    await click('[data-testid="settings-replay-first-task-guide"]');
    await wait(`location.hash==='#/' && !!document.querySelector('${guide}')`);
    await click('[data-testid="first-task-skip"]');
    await wait(`!document.querySelector('${guide}')`);
    const modifier = process.platform === "darwin" ? "meta" : "control";
    const shortcutIgnored = await js<boolean>(
      `window.dispatchEvent(new KeyboardEvent('keydown', {key:'H', ${modifier}Key:true, shiftKey:true, bubbles:true, cancelable:true}))`,
    );
    if (!shortcutIgnored) throw new Error("Onboarding shortcut is active in Work");

    await route("general");
    if (await js("!!document.querySelector('[data-testid=settings-restart-onboarding]')"))
      throw new Error("Retired onboarding button is still visible");
    const modifiers: ("meta" | "control" | "shift")[] = [modifier, "shift"];
    window.webContents.sendInputEvent({ type: "keyDown", keyCode: "H", modifiers });
    window.webContents.sendInputEvent({ type: "keyUp", keyCode: "H", modifiers });
    await wait("location.hash==='#/onboarding/welcome' && !!document.querySelector('[data-testid=first-launch-welcome]')");
    for (const next of ['[data-testid="welcome-start"]', ".phone-setup-own-key", '[data-testid="connect-ai-skip"]']) {
      const selector = JSON.stringify(`${next}:not(:disabled)`);
      await wait(`document.querySelector(${selector})`);
      if (await js("!!document.querySelector('[data-testid=onboarding-doctor-open]')"))
        throw new Error(`Doctor button is visible on an onboarding screen with ${next}`);
      await js(`document.querySelector(${selector}).click()`);
    }
    await wait(`location.hash==='#/' && !!document.querySelector('${guide}')`);
    process.stdout.write("BOSAGENT_SETTINGS_ONBOARDING_REPLAY_OK\n");
  }
  await wait("!!window.bosagent");
  await js(
    "window.bosagent.workspace({action:'setOnboarding',onboarding:{completed:true,step:'done',firstTask:'skipped'}})",
  );
  await js("window.bosagent.workspace({action:'setLocale',locale:'en-US'})");
  await js("window.bosagent.workspace({action:'setTheme',theme:'light'})");
  // The default may already map to automatic; select a different policy before
  // exercising the permission expansion confirmation and its Cancel action.
  await js("window.bosagent.workspace({action:'setPreferences',preferences:{defaultApproval:'request'}})");
  const loaded = new Promise<void>((resolve) =>
    window.webContents.once("did-finish-load", () => resolve()),
  );
  window.webContents.reload();
  await loaded;
  window.setContentSize(1440, 920);
  window.show();
  window.focus();
  if (process.env.BOSAGENT_MEMORY_SETTINGS_SMOKE === "1") {
    await runMemorySettingsSmoke(window);
    return;
  }
  if (process.env.BOSAGENT_ONBOARDING_REPLAY_SETTINGS_SMOKE === "1") {
    await checkOnboardingReplay();
    return;
  }
  await route("general");
  await wait(
    "!!document.querySelector('[data-testid=settings-restore-session]')",
  );
  await click("[data-testid=settings-restore-session]");
  await wait(
    "document.querySelector('[data-testid=settings-restore-session]').getAttribute('aria-checked')==='false'",
  );
  if (
    await js(
      "window.bosagent.workspace({action:'list'}).then(s => s.preferences.restoreSession)",
    )
  )
    throw new Error("Startup switch did not persist");
  await click("[data-testid=settings-restore-session]");
  const alignment = await js<number>(
    `Math.max(...Array.from(document.querySelectorAll('.settings-select [data-slot="select-trigger"]')).map(trigger => { const value = trigger.querySelector('[data-slot="select-value"]'); const a = trigger.getBoundingClientRect(), b = value.getBoundingClientRect(); return Math.abs((a.top+a.bottom-b.top-b.bottom)/2); }))`,
  );
  if (alignment > 1)
    throw new Error(`Select text is off-center by ${alignment}px`);
  await wait(
    "Array.from(document.querySelectorAll('[data-testid=settings-language], [data-testid=settings-theme]')).filter(button=>{const arrow=button.querySelector('.settings-select-chevron'), value=button.querySelector('[data-slot=select-value]'); return arrow?.getBoundingClientRect().width===16 && getComputedStyle(arrow).maskImage!=='none' && value.getBoundingClientRect().right<arrow.getBoundingClientRect().left;}).length===2",
  );
  await capture("settings-general-light");
  await click("[data-testid=settings-language]");
  await wait("!!document.querySelector('[role=listbox]')");
  await capture("settings-language-menu");
  window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
  await wait("!document.querySelector('[role=listbox]')");
  await route("model");
  await wait("!!document.querySelector('[data-testid=connections-empty]')");
  await capture("settings-model-light");
  await js(
    "document.querySelector('.settings-advanced')?.setAttribute('open','')",
  );
  await capture("settings-model-advanced-light");
  await route("workspace");
  await wait("!!document.querySelector('[data-testid=settings-workspace-page]')");
  if (await js("!!document.querySelector('[data-testid=settings-concurrency]') || document.body.innerText.includes('Maximum number of concurrent agents')"))
    throw new Error("Retired concurrency setting is still visible");
  await capture("settings-workspace-light");
  await click("[data-testid=settings-default-approval]");
  await wait("!!document.querySelector('[role=option][data-key=automatic]')");
  await click("[role=option][data-key=automatic]");
  await wait(
    "!!document.querySelector('[data-testid=settings-approval-confirm]')",
  );
  await wait("document.activeElement?.textContent==='Cancel'");
  await capture("settings-approval-confirm");
  await js(
    "[...document.querySelectorAll('[data-testid=settings-approval-confirm] button')].find(b=>b.textContent==='Cancel').click()",
  );
  await wait("!document.querySelector('[role=dialog]')");
  const value = await js(
    "window.bosagent.workspace({action:'list'}).then(s=>s.preferences.defaultApproval)",
  );
  if (value === "automatic") throw new Error("Cancel expanded permissions");
  await route("shortcuts");
  await capture("settings-shortcuts-light");
  await route("privacy");
  await capture("settings-privacy-light");
  await click("[data-testid=settings-clear-history]");
  await wait(
    "!!document.querySelector('[data-testid=settings-clear-history-dialog]')",
  );
  await wait("document.activeElement?.textContent==='Cancel'");
  await capture("settings-clear-confirm");
  await js(
    "[...document.querySelectorAll('[data-testid=settings-clear-history-dialog] button')].find(b=>b.textContent==='Cancel').click()",
  );
  await wait("!document.querySelector('[role=dialog]')");
  await route("mobile-binding");
  await wait(
    "!!document.querySelector('[data-testid=mobile-binding-add-device]')",
  );
  if (
    !(await js(
      "document.querySelector('[data-testid=mobile-binding-add-device]').disabled && !document.querySelector('[data-testid=mobile-binding-connected-device]')",
    ))
  )
    throw new Error("Mobile page invents a connected capability");
  await capture("settings-mobile-light");
  if (await js("!!document.querySelector('[data-testid=mobile-preview-pair]') || !!document.querySelector('[data-testid=mobile-binding-qr]')"))
    throw new Error("Unavailable SDK must not display preview binding credentials");
  for (const category of ["notifications", "plugins", "skills", "figma"]) {
    await route(category);
    await capture(`settings-${category}-light`);
    if (category === "skills") {
      await click("[data-testid=skills-view-installed]");
      await wait("!!document.querySelector('.skills-collection-empty')");
      await capture("settings-skills-empty-light");
      await click(".skills-collection-empty button");
      await wait(
        "document.querySelector('[data-testid=skills-view-discover]')?.getAttribute('aria-selected')==='true'",
      );
    }
  }
  for (const category of ["mcp", "archived", "runtime"]) {
    await route(category);
    if (category === "mcp")
      await wait("!!document.querySelector('[data-testid=mcp-page]')");
    await capture(`settings-${category}-light`);
    if (category === "mcp") {
      await click("[data-testid=mcp-add-server]");
      await wait("!!document.querySelector('input[placeholder=my-server]')");
      await capture("settings-mcp-editor-light");
    }
  }
  await route("about");
  await capture("about-light");
  await wait(
    "!!document.querySelector('[data-testid=about-version]') && !!document.querySelector('[data-testid=about-check-updates]')",
  );
  await js("window.bosagent.workspace({action:'setLocale',locale:'zh-CN'})");
  await js("window.bosagent.workspace({action:'setTheme',theme:'dark'})");
  window.setContentSize(900, 760);
  await route("general");
  await wait(
    "document.documentElement.dataset.theme==='dark' && document.documentElement.lang==='zh-CN'",
  );
  if (await js("document.documentElement.scrollWidth > innerWidth"))
    throw new Error("Settings has horizontal overflow");
  await capture("settings-general-narrow-dark");
  await route("model");
  await capture("settings-model-narrow-dark");
  await route("mobile-binding");
  await capture("mobile-unavailable-dark");
  for (const category of ["mcp", "archived", "runtime"]) {
    await route(category);
    if (category === "mcp")
      await wait("!!document.querySelector('[data-testid=mcp-page]')");
    await capture(`settings-${category}-dark`);
    if (category === "mcp") {
      await click("[data-testid=mcp-add-server]");
      await wait("!!document.querySelector('input[placeholder=my-server]')");
      await capture("settings-mcp-editor-dark");
    }
  }
  await route("about");
  await capture("about-dark");
  await route("general");
  await js("window.bosagent.workspace({action:'setLocale',locale:'ja-JP'})");
  await wait("document.documentElement.lang==='ja-JP'");
  await capture("settings-general-japanese");
  await js("window.bosagent.workspace({action:'setLocale',locale:'en-US'})");
  await js("window.bosagent.workspace({action:'setTheme',theme:'light'})");
  const created = await js<string>(
    "window.bosagent.workspace({action:'create',cwd:null}).then(s=>s.createdSessionId)",
  );
  await route("privacy");
  await click("[data-testid=settings-clear-history]");
  await wait(
    "!!document.querySelector('[data-testid=settings-clear-history-dialog]')",
  );
  await js(
    "[...document.querySelectorAll('[data-testid=settings-clear-history-dialog] button')].find(b=>b.textContent==='Confirm deletion').click()",
  );
  await wait(
    "!document.querySelector('[data-testid=settings-clear-history-dialog]')",
  );
  if (
    await js(
      `window.bosagent.workspace({action:'list'}).then(s=>s.sessions.some(item=>item.id===${JSON.stringify(created)}))`,
    )
  )
    throw new Error("Clear history did not remove the owned session");

  await checkOnboardingReplay();
  process.stdout.write(
    "BOSAGENT_SETTINGS_SMOKE_OK preferences=persisted menus=keyboard confirmations=cancel-first history=cleared mobile=unavailable themes=light-dark locales=en-zh-ja widths=1440-900\n",
  );
}
