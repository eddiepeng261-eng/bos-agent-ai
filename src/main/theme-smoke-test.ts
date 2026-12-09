import { nativeTheme, type BrowserWindow } from "electron";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { scheduledOpenEditor } from "./scheduled-tasks-smoke-test.js";

/** Actual rendered colors, including body portals, through the public desktop API. */
export async function runThemeSmoke(window: BrowserWindow): Promise<void> {
  const js = (source: string) =>
    window.webContents.executeJavaScript(source, true);
  const wait = async (expression: string) => {
    const found = await js(`new Promise(resolve => {
      const deadline = Date.now() + 6000;
      const check = () => { if (${expression}) return resolve(true);
        if (Date.now() > deadline) return resolve(false); setTimeout(check, 40); };
      check();
    })`);
    if (!found) throw new Error(`Theme smoke timed out: ${expression}`);
  };
  const color = async (
    selector: string,
    property: string,
    expected: string,
  ) => {
    await wait(`document.querySelector(${JSON.stringify(selector)})`);
    try {
      await wait(
        `getComputedStyle(document.querySelector(${JSON.stringify(selector)}))[${JSON.stringify(property)}] === ${JSON.stringify(expected)}`,
      );
    } catch {
      const actual = await js(
        `(() => { const e = document.querySelector(${JSON.stringify(selector)}); return {color:getComputedStyle(e)[${JSON.stringify(property)}], focused:document.activeElement === e, style:e.getAttribute('style'), class:e.className}; })()`,
      );
      throw new Error(
        `Theme color mismatch ${selector} ${property}: expected ${expected}, actual ${JSON.stringify(actual)}`,
      );
    }
  };
  const capture = async (name: string) => {
    const directory = process.env.BOSAGENT_UI_SCREENSHOTS_DIR;
    if (!directory) return;
    await js("new Promise(resolve => setTimeout(resolve, 450))");
    await js(
      "document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))",
    );
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, name + ".png"),
      (await window.webContents.capturePage()).toPNG(),
    );
  };
  const route = async (path: string, selector: string) => {
    await js(`location.hash = ${JSON.stringify(path)}`);
    await wait(`document.querySelector(${JSON.stringify(selector)})`);
  };
  const setTheme = async (theme: "light" | "dark" | "system") => {
    await js(
      `window.bosagent.workspace({action:'setTheme',theme:${JSON.stringify(theme)}})`,
    );
    if (nativeTheme.themeSource !== theme)
      throw new Error("Native theme did not update");
    if (theme !== "system")
      await wait(
        `document.documentElement.dataset.theme === ${JSON.stringify(theme)}`,
      );
  };
  window.setContentSize(1440, 920);
  window.show();
  window.focus();

  await color(
    '[data-testid="first-launch-welcome"]',
    "backgroundColor",
    "rgb(32, 32, 32)",
  );
  if (!window.getBackgroundColor().toLowerCase().endsWith("202020"))
    throw new Error("Native startup canvas differs from renderer");
  await capture("theme-welcome-dark");
  await route("/onboarding/ai", '[data-testid="connect-ai-page"]');
  await color(
    '[data-testid="connect-ai-page"]',
    "backgroundColor",
    "rgb(32, 32, 32)",
  );
  await capture("theme-connect-dark");

  await js(
    "window.bosagent.workspace({action:'setOnboarding',onboarding:{completed:true,step:'done'}})",
  );
  const entered = new Promise<void>((resolve) =>
    window.webContents.once("did-finish-load", () => resolve()),
  );
  window.webContents.reload();
  await entered;
  await route("/", '[data-testid="workspace-root"]');
  await color(
    '[data-testid="workspace-sidebar"]',
    "backgroundColor",
    "rgb(24, 24, 24)",
  );
  await color('[data-testid="workspace-root"]', "color", "rgb(236, 236, 236)");
  await color('.workspace-brand', "color", "rgb(236, 236, 236)");
  await color('.workspace-hero-subtitle', "color", "rgb(196, 196, 196)");
  await color('.workspace-mode-switch', "backgroundColor", "rgb(30, 30, 30)");
  await color('.workspace-mode-pill', "backgroundColor", "rgb(53, 53, 53)");
  await color('.workspace-project-bar', "backgroundColor", "rgb(37, 37, 37)");
  await color('.workspace-project-bar', "borderTopColor", "rgb(58, 58, 58)");
  await color('.workspace-editor-surface', "backgroundColor", "rgb(41, 41, 41)");
  await color('.workspace-suggestions > button', "backgroundColor", "rgb(32, 32, 32)");
  await color('.workspace-send', "backgroundColor", "rgb(59, 131, 248)");
  const icons = await js(`(async () => {
    await document.fonts.ready;
    const results = [];
    for (const element of document.querySelectorAll('.workspace-root img')) {
      const style = getComputedStyle(element);
      const match = style.content.match(/^url\\(["']?(.*?)["']?\\)$/);
      if (!match || !match[1].includes('/assets/workspace/dark/')) continue;
      const asset = new Image(); asset.src = match[1]; await asset.decode();
      const rect = element.getBoundingClientRect();
      if (Math.abs(asset.naturalWidth - rect.width) > .51 ||
          Math.abs(asset.naturalHeight - rect.height) > .51)
        throw new Error('Dark icon geometry mismatch: ' + element.src + ' ' +
          JSON.stringify({asset:[asset.naturalWidth,asset.naturalHeight],render:[rect.width,rect.height]}));
      results.push(match[1].split('/').pop());
    }
    return results;
  })()`);
  if (icons.length < 8) throw new Error('Dark Figma icons did not render');
  process.stdout.write(`BOSAGENT_DARK_FIGMA_ASSETS_OK: ${icons.join(', ')}\n`);
  const contrast = await js(`(() => {
    const probe = document.createElement('span'); document.body.append(probe);
    const luminance = name => {
      probe.style.color = 'var(' + name + ')';
      const channels = getComputedStyle(probe).color.match(/[\\d.]+/g).slice(0,3).map(Number).map(v => {
        const s = v / 255; return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4;
      });
      return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722;
    };
    const pairs = [];
    for (const bg of ['--bg-canvas','--bg-sidebar','--bg-surface','--bg-elevated','--bg-hover']) {
      for (const fg of ['--text-primary','--text-secondary','--text-muted','--text-accent']) pairs.push([fg,bg,4.5]);
      for (const fg of ['--icon-default','--border-control','--focus-ring']) pairs.push([fg,bg,3]);
    }
    for (const bg of ['--action-primary','--action-hover','--action-pressed']) pairs.push(['--text-on-accent',bg,4.5]);
    for (const status of ['success','warning','danger','info','neutral']) pairs.push(['--status-'+status,'--status-'+status+'-bg',4.5]);
    const results = pairs.map(([fg,bg,minimum]) => {
      const a = luminance(fg), b = luminance(bg); return {fg,bg,minimum,ratio:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)};
    });
    probe.remove(); return results;
  })()`);
  for (const pair of contrast)
    if (pair.ratio < pair.minimum)
      throw new Error(`Insufficient contrast: ${JSON.stringify(pair)}`);
  process.stdout.write(
    `BOSAGENT_THEME_CONTRAST_OK: ${contrast.length} pairs, minimum ${Math.min(...contrast.map((p: { ratio: number }) => p.ratio)).toFixed(2)}:1\n`,
  );
  await capture("theme-work-dark");
  await js(
    "document.querySelector('.workspace-project-bar button[aria-haspopup=menu]').click()",
  );
  await color('[role="menu"]', "backgroundColor", "rgb(42, 42, 42)");
  await setTheme("light");
  await color('[role="menu"]', "backgroundColor", "rgb(255, 255, 255)");
  await color('.workspace-editor-surface', "backgroundColor", "rgb(255, 255, 255)");
  await color('.workspace-mode-switch', "backgroundColor", "rgb(230, 230, 230)");
  await setTheme("dark");
  await js(
    "document.querySelector('.workspace-project-bar button[aria-haspopup=menu]').click()",
  );
  await js(
    "document.querySelector('[data-testid=workspace-mode-chat]').click()",
  );
  await color(
    '[data-testid="chat-composer"]',
    "backgroundColor",
    "rgb(42, 42, 42)",
  );
  await color('[data-testid="chat-input"]', "color", "rgb(236, 236, 236)");
  await color(
    '[data-testid="chat-send"]',
    "backgroundColor",
    "rgb(51, 51, 51)",
  );
  await capture("theme-chat-dark");
  await js(
    "document.querySelector('[data-testid=workspace-mode-work]').click()",
  );

  await route("/settings/general", '[data-testid="settings-theme"]');
  await setTheme("light");
  await color(
    '[data-testid="settings-root"]',
    "backgroundColor",
    "rgb(255, 255, 255)",
  );
  await setTheme("dark");
  await color(
    '[data-testid="settings-root"]',
    "backgroundColor",
    "rgb(32, 32, 32)",
  );
  const loaded = new Promise<void>((resolve) =>
    window.webContents.once("did-finish-load", () => resolve()),
  );
  window.webContents.reload();
  await loaded;
  await color(
    '[data-testid="settings-root"]',
    "backgroundColor",
    "rgb(32, 32, 32)",
  );
  if (
    (await js(
      "window.bosagent.workspace({action:'list'}).then(s=>s.theme)",
    )) !== "dark"
  )
    throw new Error("Theme did not persist");
  await route("/settings/about", '[data-testid="settings-about-page"]');
  await color(".about-brand", "backgroundColor", "rgb(42, 42, 42)");
  await capture("theme-about-dark");

  await route("/scheduled", '[data-testid="scheduled-page"]');
  await scheduledOpenEditor(window);
  await color(
    '[data-testid="scheduled-editor"]',
    "backgroundColor",
    "rgb(42, 42, 42)",
  );
  await color('[data-testid="scheduled-name"]', "color", "rgb(245, 245, 245)");
  await color(
    '[data-testid="scheduled-name"]',
    "borderTopColor",
    "rgb(133, 133, 133)",
  );
  await color(
    '[data-testid="scheduled-name"]',
    "backgroundColor",
    "rgb(42, 42, 42)",
  );
  await js(`(() => {
    const name = document.querySelector('[data-testid=scheduled-name]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(name, 'Theme verification');
    name.dispatchEvent(new Event('input', {bubbles:true}));
    const prompt = document.querySelector('[data-testid=scheduled-prompt]');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(prompt, 'Review the theme');
    prompt.dispatchEvent(new Event('input', {bubbles:true}));
  })()`);
  await wait(
    "document.querySelector('[data-testid=scheduled-save]')?.disabled === false",
  );
  await color(
    '[data-testid="scheduled-save"]',
    "backgroundColor",
    "rgb(27, 100, 216)",
  );
  await js("document.querySelector('[data-testid=scheduled-name]').focus()");
  await color(
    '[data-testid="scheduled-name"]',
    "borderTopColor",
    "rgb(156, 194, 255)",
  );
  await js("document.querySelector('[data-testid=scheduled-time]').click()");
  await color(
    '[data-testid="scheduled-picker-popover"]',
    "backgroundColor",
    "rgb(42, 42, 42)",
  );
  await color(
    '[data-testid="scheduled-picker-apply"]',
    "backgroundColor",
    "rgb(27, 100, 216)",
  );
  await capture("theme-scheduled-dark");
  await setTheme("light");
  await color(
    '[data-testid="scheduled-editor"]',
    "backgroundColor",
    "rgb(255, 255, 255)",
  );
  await color('[data-testid="scheduled-name"]', "color", "rgb(24, 24, 27)");
  await wait(
    "document.querySelector('[data-testid=scheduled-name]').value === 'Theme verification' && document.querySelector('[data-testid=scheduled-prompt]').value === 'Review the theme'",
  );
  await capture("theme-scheduled-light");

  // Emulate OS scheme changes without modifying the user's macOS appearance.
  await setTheme("system");
  window.webContents.debugger.attach("1.3");
  try {
    for (const scheme of ["dark", "light"] as const) {
      await window.webContents.debugger.sendCommand(
        "Emulation.setEmulatedMedia",
        { features: [{ name: "prefers-color-scheme", value: scheme }] },
      );
      await wait(
        `document.documentElement.dataset.theme === ${JSON.stringify(scheme)}`,
      );
      await color(
        '[data-testid="scheduled-editor"]',
        "backgroundColor",
        scheme === "dark" ? "rgb(42, 42, 42)" : "rgb(255, 255, 255)",
      );
    }
  } finally {
    window.webContents.debugger.detach();
  }
  process.stdout.write(
    "BOSAGENT_THEME_SMOKE_OK: native-startup, welcome, connect, work, chat, menu, contrast, settings, reload, about, scheduled, portal, focus, live-switch, preserved-input, emulated-system\n",
  );
}
