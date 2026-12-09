import { nativeTheme, type BrowserWindow } from "electron";
import type { ThemePreference } from "../shared/workspace";
import { waitForDom } from "./smoke-harness";

export async function setUsageSmokeTheme(window: BrowserWindow, theme: ThemePreference) {
  await window.webContents.executeJavaScript(
    `window.bosagent.workspace({action:'setTheme', theme:${JSON.stringify(theme)}})`,
    true,
  );
  if (nativeTheme.themeSource !== theme) throw new Error("Native usage theme did not update");
  const mode = nativeTheme.shouldUseDarkColors ? "dark" : "light";
  await waitForDom(window, `(() => {
    const mode = ${JSON.stringify(mode)};
    const root = document.documentElement;
    const card = document.querySelector('.usage-card');
    return root.dataset.theme === mode && getComputedStyle(root).colorScheme === mode
      && card && (mode !== 'dark' || getComputedStyle(card).borderTopColor === 'rgb(64, 64, 64)');
  })()`, { errorPrefix: `Usage page did not render the ${mode} theme` });
}

/** Measures intermediate DOM commits as well as painted frames in the real page. */
export async function runUsageRefreshSmoke(window: BrowserWindow) {
  const js = (code: string) => window.webContents.executeJavaScript(code, true);
  const theme = nativeTheme.themeSource;
  for (const [mode, position] of [
    ["light", 0],
    ["light", 220],
    ["dark", 0],
  ] as const) {
    await setUsageSmokeTheme(window, mode);
    await js(`new Promise(resolve => {
      const scroll = document.querySelector('.settings-scroll');
      scroll.scrollTop = ${position};
      requestAnimationFrame(() => requestAnimationFrame(resolve));
    })`);
    await js(`(() => {
      const selectors = ['.usage-content h1', '.usage-updated', '.usage-filters',
        '.usage-grid', '.token-activity', '.usage-trend', '.usage-details'];
      const scroll = document.querySelector('.settings-scroll');
      const button = document.querySelector('.usage-refresh');
      const boxes = () => selectors.map(selector => {
        const rect = document.querySelector(selector)?.getBoundingClientRect();
        return rect ? [rect.x, rect.y, rect.width, rect.height] : null;
      });
      const initial = boxes();
      const before = scroll.scrollTop;
      const probe = { frames: 0, moved: [], missing: [], blank: false, busy: false };
      const sample = () => {
        probe.frames++;
        probe.busy ||= button.getAttribute('aria-busy') === 'true';
        const current = boxes();
        selectors.forEach((selector, i) => {
          if (!current[i]) probe.missing.push(selector);
          else if (current[i].some((value, j) => Math.abs(value - initial[i][j]) > 1))
            probe.moved.push(selector);
        });
        if (Math.abs(scroll.scrollTop - before) > 1) probe.moved.push('scroll');
        probe.blank ||= Array.from(document.querySelectorAll('.usage-metric strong'))
          .some(node => node.textContent === '—');
      };
      let running = true;
      const frame = () => { if (running) { sample(); requestAnimationFrame(frame); } };
      const observer = new MutationObserver(sample);
      observer.observe(document.querySelector('.usage-page'), {
        subtree: true, childList: true, attributes: true, characterData: true
      });
      requestAnimationFrame(frame);
      window.usageRefreshProbe = { probe, stop() {
        sample(); running = false; observer.disconnect(); return probe;
      }};
      button.click();
    })()`);
    const deadline = Date.now() + 12_000;
    while (
      !(await js(
        "window.usageRefreshProbe.probe.busy && document.querySelector('.usage-refresh').getAttribute('aria-busy') === 'false'",
      ))
    ) {
      if (Date.now() > deadline)
        throw new Error("Usage refresh did not finish");
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    await js(
      "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))",
    );
    const probe = await js("window.usageRefreshProbe.stop()");
    if (probe.moved.length || probe.missing.length || probe.blank)
      throw new Error(
        `Usage refresh shifted ${mode}/${position}: ${JSON.stringify(probe)}`,
      );
    process.stdout.write(
      `USAGE_REFRESH_STABLE ${mode} scroll=${position} samples=${probe.frames}\n`,
    );
  }
  await setUsageSmokeTheme(window, theme);
}
