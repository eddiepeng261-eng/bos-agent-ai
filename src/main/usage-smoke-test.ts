import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { nativeTheme, type BrowserWindow } from "electron";
import { resolveOmpDataPaths } from "./omp/data-paths";
import { OmpSessionIndexStore } from "./omp/session-index";
import { userDataDirectory } from "./user-data-directory";
import { runUsageRefreshSmoke, setUsageSmokeTheme } from "./usage-refresh-smoke-test";

export async function runUsageSmoke(window: BrowserWindow) {
  const paths = resolveOmpDataPaths(userDataDirectory());
  const index = new OmpSessionIndexStore(join(paths.hostRoot, "sessions.json"));
  const sessionId = randomUUID();
  const nativeId = randomUUID();
  const directory = join(paths.sessionRoot, sessionId);
  await mkdir(directory, { recursive: true });
  await index.create({
    sessionId,
    cwd: paths.userDataRoot,
    kind: "work",
    title: "Usage smoke session",
    permissionProfile: "default",
  });
  const timestamp = new Date().toISOString();
  const entries = [
    {
      type: "session",
      version: 3,
      id: nativeId,
      cwd: paths.userDataRoot,
      timestamp,
    },
    {
      type: "message",
      id: "abcdabcd",
      parentId: null,
      timestamp,
      message: {
        role: "assistant",
        provider: "fixture",
        model: "test-model",
        usage: { input: 2500, output: 9, totalTokens: 2509 },
      },
    },
  ];
  await writeFile(
    join(directory, "native.jsonl"),
    entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n",
  );
  // More than ten sessions exercise the production cap and the model breakdown.
  for (let i = 0; i < 11; i++) {
    const id = randomUUID();
    await index.create({
      sessionId: id,
      cwd: paths.userDataRoot,
      kind: i % 2 ? "chat" : "work",
      title: `Design fixture ${i + 1}`,
      permissionProfile: "default",
    });
    const folder = join(paths.sessionRoot, id);
    await mkdir(folder, { recursive: true });
    const rows = Array.from({ length: 7 }, (_, day) => ({
      type: "message",
      id: `${i}-${day}`,
      timestamp: new Date(Date.now() - (6 - day) * 86_400_000).toISOString(),
      message: {
        role: "assistant",
        provider: ["Anthropic", "Z.ai", "OpenAI", "Anthropic"][i % 4],
        model: ["Claude Sonnet", "GLM Flash", "GPT-4.1", "Claude Opus"][i % 4],
        usage: { totalTokens: (i + 1) * (day + 1) * 100 },
      },
    }));
    await writeFile(
      join(folder, "native.jsonl"),
      rows.map((row) => JSON.stringify(row)).join("\n") + "\n",
    );
  }
  const js = (code: string) =>
    window.webContents.executeJavaScript(`{ ${code} }`, true);
  const wait = async (condition: string) => {
    const limit = Date.now() + 12_000;
    while (!(await js(condition))) {
      if (Date.now() >= limit) {
        process.stdout.write(
          "USAGE_WAIT_STATE " +
            (await js(
              "JSON.stringify({scope:document.querySelector('.usage-scope')?.textContent,rows:document.querySelectorAll('.usage-model-table .usage-data-row').length,options:Array.from(document.querySelectorAll('[data-usage-model-option]')).map(node=>({tag:node.tagName,role:node.getAttribute('role'),checked:node.getAttribute('aria-checked')}))})",
            )) +
            "\n",
        );
        throw new Error(`Usage smoke timed out: ${condition}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  await wait("!!window.bosagent");
  await js("window.bosagent.workspace({action:'setLocale',locale:'en-US'})");
  await js(
    "window.bosagent.workspace({action:'setOnboarding',onboarding:{completed:true,step:'done'}})",
  );
  const loaded = new Promise<void>((resolve) =>
    window.webContents.once("did-finish-load", () => resolve()),
  );
  window.webContents.reload();
  await loaded;
  await js("location.hash='/settings/usage'");
  await wait(
    "!!document.querySelector('[data-testid=usage-page] .usage-metric strong')",
  );
  await wait(
    "document.querySelectorAll('.usage-session-table .usage-data-row').length === 10 && document.querySelectorAll('.usage-metric strong')[2].textContent === '12'",
  );
  await wait(
    "Array.from(document.querySelectorAll('.usage-custom img')).every(img => img.complete && img.naturalWidth > 0 && img.width === img.naturalWidth && img.height === img.naturalHeight)",
  );
  const capture = async (name: string) => {
    const root = process.env.BOSAGENT_USAGE_SCREENSHOT_DIR;
    if (!root) return;
    await mkdir(root, { recursive: true });
    await writeFile(
      join(root, name + ".png"),
      (await window.webContents.capturePage()).toPNG(),
    );
  };
  if (process.env.BOSAGENT_USAGE_SCREENSHOT_DIR) {
    window.setContentSize(1440, 1860);
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  const minimum = window.getMinimumSize();
  window.setMinimumSize(0, 0);
  for (const width of [1440, 850, 390]) {
    window.setContentSize(width, 920);
    await wait(`innerWidth === ${width}`);
    const fits = await js(`(() => {
      const wrap = document.querySelector('.usage-table-wrap');
      const grid = document.querySelector('.usage-session-table');
      return !document.querySelector('.usage-details table') &&
        wrap.scrollWidth <= wrap.clientWidth + 1 &&
        grid.getBoundingClientRect().width <= wrap.clientWidth + 1;
    })()`);
    if (!fits)
      throw new Error(`Usage session div layout overflow at ${width}px`);
    await js(
      "document.querySelector('.usage-details').scrollIntoView({block:'center',behavior:'instant'})",
    );
    await capture(`session-width-${width}`);
    await js("document.querySelector('.settings-scroll').scrollTop = 0");
  }
  window.setContentSize(1440, 1860);
  window.setMinimumSize(minimum[0], minimum[1]);
  await wait("innerWidth === 1440");
  const geometry = await js(`(() => {
    const styles = selector => { const node = document.querySelector(selector); const css = getComputedStyle(node); return [css.fontSize, css.lineHeight]; };
    return JSON.stringify({ heading: styles('.usage-content h1'), metric: styles('.usage-metric strong'),
      header: styles('.usage-page [role=columnheader]'), cell: styles('.usage-page [role=cell]'),
      modelWidth: document.querySelector('.usage-model-filter').getBoundingClientRect().width,
      chartHeight: document.querySelector('.usage-trend-graphic svg').getBoundingClientRect().height });
  })()`);
  if (
    geometry !==
    JSON.stringify({
      heading: ["24px", "32px"],
      metric: ["30px", "36px"],
      header: ["12px", "16px"],
      cell: ["14px", "24px"],
      modelWidth: 120,
      chartHeight: 192,
    })
  )
    throw new Error(`Usage geometry mismatch: ${geometry}`);
  await capture("by-session");
  await js(
    "Array.from(document.querySelectorAll('.usage-details button')).find(button => button.textContent === 'By model').click()",
  );
  await wait(
    "document.querySelectorAll('.usage-model-table .usage-data-row').length === 5",
  );
  await capture("by-model");
  // Custom opens a real range calendar; incomplete/cancelled selection keeps the scope.
  await js("document.querySelector('.usage-custom').click()");
  await wait("!!document.querySelector('[data-testid=usage-date-popover]')");
  await new Promise((resolve) => setTimeout(resolve, 200));
  await capture("custom-date");
  const unchangedScope = await js(
    "document.querySelector('.usage-scope').textContent",
  );
  await js(
    "document.querySelector('[data-testid=usage-date-popover]').dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}))",
  );
  await wait("!document.querySelector('[data-testid=usage-date-popover]')");
  if (
    (await js("document.querySelector('.usage-scope').textContent")) !==
    unchangedScope
  )
    throw new Error("Dismissing custom dates changed the usage scope");
  await js("document.querySelector('.usage-custom').click()");
  await wait("!!document.querySelector('[data-testid=usage-date-popover]')");
  const calendarBounds = await js(`(() => {
    const dates = Array.from(document.querySelectorAll('[data-usage-day]'));
    const today = new Intl.DateTimeFormat('sv-SE').format(new Date());
    return dates.filter(node => node.dataset.usageDay > today).every(node => node.getAttribute('aria-disabled') === 'true') &&
      document.querySelector('[data-testid=usage-date-next]').hasAttribute('disabled');
  })()`);
  if (!calendarBounds)
    throw new Error("Custom date picker allows future dates");
  await js(`(() => {
    const today = new Intl.DateTimeFormat('sv-SE').format(new Date());
    document.querySelector('[data-usage-day="' + today + '"]').click();
  })()`);
  await wait("!!document.querySelector('[data-testid=usage-date-popover]')");
  await js(`(() => {
    const today = new Intl.DateTimeFormat('sv-SE').format(new Date());
    document.querySelector('[data-usage-day="' + today + '"]').click();
  })()`);
  await wait(
    "!document.querySelector('[data-testid=usage-date-popover]') && document.querySelector('.usage-scope').textContent.includes('1 day')",
  );
  const dateEcho = await js(
    "document.querySelector('.usage-custom').textContent.includes(new Intl.DateTimeFormat('sv-SE').format(new Date()).replaceAll('-', '/'))",
  );
  process.stdout.write(`USAGE_DATE_ECHO ${dateEcho}\n`);
  window.setContentSize(1260, 800);
  await wait("innerWidth === 1260 && innerHeight === 800");
  await runUsageRefreshSmoke(window);
  await js(
    "document.querySelector('.settings-scroll').scrollTop = 100; document.querySelector('.usage-custom').click()",
  );
  await wait("!!document.querySelector('[data-testid=usage-date-previous]')");
  await js(
    "document.querySelector('[data-testid=usage-date-previous]').click(); const now = new Date(); window.usagePastRange = [5,9].map(day => new Date(Date.UTC(now.getFullYear(),now.getMonth()-1,day)).toISOString().slice(0,10))",
  );
  await wait(
    "!!document.querySelector('[data-usage-day=\"' + window.usagePastRange[0] + '\"]')",
  );
  await js(
    "document.querySelector('[data-usage-day=\"' + window.usagePastRange[0] + '\"]').click()",
  );
  await js(
    "document.querySelector('[data-usage-day=\"' + window.usagePastRange[1] + '\"]').click()",
  );
  await wait(
    "!document.querySelector('[data-testid=usage-date-popover]') && document.querySelector('.usage-custom').textContent.includes(window.usagePastRange[1].replaceAll('-', '/')) && document.querySelector('.usage-grid').getAttribute('aria-busy') === 'false'",
  );
  if (
    Math.abs(
      (await js("document.querySelector('.settings-scroll').scrollTop")) - 100,
    ) > 1
  )
    throw new Error("Custom date selection changed the scroll position");
  await capture("custom-selected");
  await js("document.querySelector('.usage-custom').click()");
  await wait(
    "!!document.querySelector('[data-usage-day=\"' + window.usagePastRange[0] + '\"]') && !!document.querySelector('[data-usage-day=\"' + window.usagePastRange[1] + '\"]')",
  );
  await new Promise((resolve) => setTimeout(resolve, 200));
  await capture("custom-reopened");
  await js(
    "document.querySelector('[data-testid=usage-date-popover]').dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}))",
  );
  await wait("!document.querySelector('[data-testid=usage-date-popover]')");

  await js(
    "Array.from(document.querySelectorAll('.usage-filters button')).find(node => node.textContent === 'Last 7 days').click()",
  );
  await wait(
    "document.querySelectorAll('.usage-model-table .usage-data-row').length === 5",
  );
  window.setContentSize(1260, 800);
  await wait("innerWidth === 1260 && innerHeight === 800");
  const checkScroll = async (
    label: string,
    action: string | (() => Promise<void>),
    settled: string,
    focus?: string,
    position = 220,
  ) => {
    await js(`(() => {
      const scroll = document.querySelector('.settings-scroll');
      scroll.scrollTop = ${position};
      const control = ${focus ?? "null"};
      control?.focus({preventScroll:true});
      window.usageScrollControl = control;
      window.usageScrollProbe = { before: scroll.scrollTop, minimum: scroll.scrollTop, running: true };
      const sample = () => { const probe = window.usageScrollProbe; if (!probe.running) return; probe.minimum = Math.min(probe.minimum, scroll.scrollTop); requestAnimationFrame(sample); };
      requestAnimationFrame(sample);
    })()`);
    if (typeof action === "string") await js(action);
    else await action();
    await wait(settled);
    const snapshot = await js(
      "window.usageScrollProbe.running = false; JSON.stringify({...window.usageScrollProbe, after: document.querySelector('.settings-scroll').scrollTop, focusKept: !window.usageScrollControl || document.activeElement === window.usageScrollControl})",
    );
    const probe = JSON.parse(snapshot);
    if (
      probe.before < 90 ||
      Math.abs(probe.after - probe.before) > 1 ||
      Math.abs(probe.minimum - probe.before) > 1 ||
      !probe.focusKept
    )
      throw new Error(`${label} moved the viewport or focus: ${snapshot}`);
    process.stdout.write(`USAGE_SCROLL_STABLE ${label} ${probe.after}\n`);
  };
  for (const interval of ["week", "year", "day"]) {
    await checkScroll(
      `trend-${interval}`,
      async () => {
        window.webContents.focus();
        if (interval === "year") {
          window.webContents.sendInputEvent({
            type: "keyDown",
            keyCode: "Space",
          });
          window.webContents.sendInputEvent({
            type: "keyUp",
            keyCode: "Space",
          });
        } else {
          await js(
            "document.querySelector('[data-usage-trend-interval]').click()",
          );
        }
        await wait(
          "document.querySelectorAll('.usage-trend-popover [role=option]').length === 3",
        );
        await wait(
          "document.querySelector('.usage-trend-popover').contains(document.activeElement)",
        );
        if (interval === "week") {
          await new Promise((resolve) => setTimeout(resolve, 150));
          await capture("trend-select-open");
          const theme = nativeTheme.themeSource;
          await setUsageSmokeTheme(window, "dark");
          await capture("trend-select-open-dark");
          await setUsageSmokeTheme(window, theme);
        }
        if (interval === "year") {
          window.webContents.sendInputEvent({
            type: "keyDown",
            keyCode: "End",
          });
          window.webContents.sendInputEvent({ type: "keyUp", keyCode: "End" });
          await wait(
            "document.querySelector('.usage-trend-popover [data-key=year]').getAttribute('data-focused') === 'true'",
          );
          window.webContents.sendInputEvent({
            type: "keyDown",
            keyCode: "Return",
          });
          window.webContents.sendInputEvent({
            type: "keyUp",
            keyCode: "Return",
          });
          return;
        }
        const point = await js(`(() => {
          const rect = document.querySelector('.usage-trend-popover [role=option][data-key="${interval}"]').getBoundingClientRect();
          return {x:Math.round(rect.x + rect.width / 2), y:Math.round(rect.y + rect.height / 2)};
        })()`);
        window.webContents.focus();
        window.webContents.sendInputEvent({ type: "mouseMove", ...point });
        window.webContents.sendInputEvent({
          type: "mouseDown",
          ...point,
          button: "left",
          clickCount: 1,
        });
        window.webContents.sendInputEvent({
          type: "mouseUp",
          ...point,
          button: "left",
          clickCount: 1,
        });
      },
      `document.querySelector('[data-usage-trend-interval]').dataset.usageTrendInterval === "${interval}" && !document.querySelector('.usage-trend-popover') && document.querySelector('.usage-grid').getAttribute('aria-busy') === 'false'`,
      "document.querySelector('[data-usage-trend-interval]')",
    );
  }
  await js("document.querySelector('[data-usage-trend-interval]').click()");
  await wait("!!document.querySelector('.usage-trend-popover')");
  window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
  window.webContents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
  await wait(
    "!document.querySelector('.usage-trend-popover') && document.activeElement === document.querySelector('[data-usage-trend-interval=day]')",
  );
  for (const kind of ["Work", "Chat", "All"]) {
    await checkScroll(
      `kind-${kind}`,
      `Array.from(document.querySelectorAll('.usage-filters button')).find(node => node.textContent === '${kind}').click()`,
      `!!document.querySelector('.usage-model-table') && document.querySelector('.usage-grid').getAttribute('aria-busy') === 'false'`,
    );
  }
  for (const period of ["Today", "Last 30 days", "Last 7 days"]) {
    await checkScroll(
      `period-${period}`,
      `Array.from(document.querySelectorAll('.usage-filters button')).find(node => node.textContent === '${period}').click()`,
      `!!document.querySelector('.usage-model-table') && document.querySelector('.usage-grid').getAttribute('aria-busy') === 'false'`,
    );
  }
  await checkScroll(
    "model-single",
    `document.querySelector('.usage-model-name').click()`,
    "document.querySelectorAll('.usage-model-table .usage-data-row').length === 1",
  );
  await js(
    "document.querySelector('.settings-scroll').scrollTop = 100; document.querySelector('.usage-model-trigger').click()",
  );
  await wait(
    "document.querySelectorAll('[data-usage-model-option]').length === 6",
  );
  await checkScroll(
    "model-all",
    "document.querySelector('[data-usage-model-option=all] input').click()",
    "document.querySelectorAll('.usage-model-table .usage-data-row').length === 5",
    undefined,
    100,
  );
  const specific =
    "Array.from(document.querySelectorAll('[data-usage-model-option]')).filter(node => node.dataset.usageModelOption !== 'all')";
  await checkScroll(
    "model-multiple-first",
    `${specific}[0].querySelector("input").click()`,
    "document.querySelectorAll('.usage-model-table .usage-data-row').length === 1",
    undefined,
    100,
  );
  await checkScroll(
    "model-multiple-second",
    async () => {
      const point = JSON.parse(
        await js(
          `(() => { const rect = ${specific}[1].getBoundingClientRect(); return JSON.stringify({x:Math.round(rect.x+rect.width/2),y:Math.round(rect.y+rect.height/2)}); })()`,
        ),
      );
      window.webContents.focus();
      window.webContents.sendInputEvent({ type: "mouseMove", ...point });
      window.webContents.sendInputEvent({
        type: "mouseDown",
        ...point,
        button: "left",
        clickCount: 1,
      });
      window.webContents.sendInputEvent({
        type: "mouseUp",
        ...point,
        button: "left",
        clickCount: 1,
      });
    },
    "document.querySelectorAll('.usage-model-table .usage-data-row').length === 2",
    undefined,
    100,
  );
  const exclusive = await js(
    "!document.querySelector('[data-usage-model-option=all] input').checked && Array.from(document.querySelectorAll('[data-usage-model-option]')).filter(node => node.querySelector('input').checked).length === 2",
  );
  if (!exclusive)
    throw new Error("All models is not exclusive with specific models");
  await new Promise((resolve) => setTimeout(resolve, 200));
  await capture("model-multiple");
  await js(
    "document.querySelector('[data-usage-model-option=all] input').click()",
  );
  await wait(
    "document.querySelectorAll('.usage-model-table .usage-data-row').length === 5 && document.querySelector('[data-usage-model-option=all] input').checked",
  );
  for (let i = 0; i < 4; i++) {
    await js(
      `Array.from(document.querySelectorAll('[data-usage-model-option]')).filter(node => node.dataset.usageModelOption !== 'all' && node.dataset.usageModelOption !== 'fixture/test-model')[${i}].querySelector("input").click()`,
    );
    await wait(
      `document.querySelectorAll('.usage-model-table .usage-data-row').length === ${i + 1}`,
    );
  }
  if (
    (await js("document.querySelectorAll('.usage-trend polyline').length")) !==
    4
  )
    throw new Error("Four selected models must render four independent lines");
  await js(
    "document.querySelector('.usage-model-options').dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}))",
  );
  await wait("!document.querySelector('.usage-model-options')");
  await js(
    "document.querySelector('.usage-trend').scrollIntoView({block:'center',behavior:'instant'})",
  );
  await capture("four-model-trend");
  await js(
    "document.querySelector('.settings-scroll').scrollTop = 100; document.querySelector('.usage-model-trigger').click()",
  );
  await wait("!!document.querySelector('[data-usage-model-option=all]')");
  await js(
    "document.querySelector('[data-usage-model-option=all] input').click()",
  );
  await wait(
    "document.querySelectorAll('.usage-model-table .usage-data-row').length === 5",
  );
  const cleared = await js(
    "Array.from(document.querySelectorAll('[data-usage-model-option]')).filter(node => node.dataset.usageModelOption !== 'all').every(node => !node.querySelector('input').checked)",
  );
  if (!cleared) throw new Error("All models did not clear specific selections");
  await js(`${specific}[0].querySelector("input").click()`);
  await wait(
    "document.querySelectorAll('.usage-model-table .usage-data-row').length === 1",
  );
  await js(`${specific}[0].querySelector("input").click()`);
  await wait(
    "document.querySelectorAll('.usage-model-table .usage-data-row').length === 5 && document.querySelector('[data-usage-model-option=all] input').checked",
  );
  await js(
    "document.querySelector('.usage-model-options').dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}))",
  );
  await wait("!document.querySelector('.usage-model-options')");
  await checkScroll(
    "group-session",
    `Array.from(document.querySelectorAll('.usage-details button')).find(node => node.textContent === 'By session').click()`,
    "document.querySelectorAll('.usage-session-table .usage-data-row').length === 10",
  );
  await checkScroll(
    "group-model",
    `Array.from(document.querySelectorAll('.usage-details button')).find(node => node.textContent === 'By model').click()`,
    "document.querySelectorAll('.usage-model-table .usage-data-row').length === 5",
  );
  if (!dateEcho)
    throw new Error("Custom trigger does not show the selected date range");
  await js(
    "Array.from(document.querySelectorAll('.usage-details button')).find(button => button.textContent === 'By session').click()",
  );
  await wait(
    "document.querySelectorAll('.usage-session-table .usage-data-row').length === 10",
  );
  if (process.env.BOSAGENT_USAGE_SCREENSHOT_DIR) {
    window.setContentSize(850, 920);
    await new Promise((resolve) => setTimeout(resolve, 150));
    await capture("narrow");
    const theme = nativeTheme.themeSource;
    await setUsageSmokeTheme(window, "dark");
    await capture("narrow-dark");
    await setUsageSmokeTheme(window, theme);
  }
  await js("document.querySelector('.usage-link').click()");
  await wait(
    "!!document.querySelector('.usage-session-dialog[open]') && document.querySelector('.usage-session-dialog').innerText.includes('Recorded calls')",
  );
  const beforeDeletion = await js(
    "window.bosagent.usageRead({type:'activity',timeZone:'UTC'}).then(result => result.data.reduce((sum,day)=>sum+day.tokens,0))",
  );
  await js(
    "document.querySelector('.usage-session-dialog button[aria-label=Close]').click()",
  );
  await wait("!!document.querySelector('.token-activity-grid button')");
  await js(
    "const cell = Array.from(document.querySelectorAll('.token-activity-grid button')).at(-1); cell.dispatchEvent(new MouseEvent('mouseover', { bubbles:true }));",
  );
  await wait(
    "document.querySelectorAll('.token-activity-grid button[data-highlight=true]').length === 1 && !!document.querySelector('.token-activity-tooltip time')",
  );
  const hoverDetails = await js(`(() => {
    const tooltip = document.querySelector('.token-activity-tooltip');
    const cell = document.querySelector('.token-activity-grid button[data-highlight=true]');
    return !document.querySelector('.token-activity-filters') &&
      !document.querySelector('.token-activity').textContent.includes('部分历史用量未记录') &&
      tooltip.children.length === 2 && tooltip.firstElementChild.tagName === 'TIME' &&
      cell.getAttribute('aria-label') === cell.title && cell.title.includes('48,709') && tooltip.lastElementChild.textContent === '48.71K tokens';
  })()`);
  if (!hoverDetails)
    throw new Error(
      "Heatmap must show only the hovered date and daily Token total",
    );
  await capture("heatmap-hover");
  await js(
    `window.bosagent.workspace({action:'archive',sessionId:${JSON.stringify(sessionId)}}).then(() => window.bosagent.workspace({action:'deleteArchived',sessionId:${JSON.stringify(sessionId)}}))`,
  );
  const retained = await js(
    `window.bosagent.usageRead({type:'activity',timeZone:'UTC'}).then(result => result.data.reduce((sum,day)=>sum+day.tokens,0))`,
  );
  if (retained !== beforeDeletion || (await index.get(sessionId)))
    throw new Error("Usage archive deletion did not retain the token total");
  await wait(
    "document.querySelectorAll('.usage-metric strong')[2]?.textContent === '11'",
  );
  for (const [locale, title, diagnostics, activityTokens] of [
    ["zh-CN", "用量统计", "上下文诊断", "4.87万 Token"],
    ["ja-JP", "使用量", "コンテキスト診断", "4.87万 トークン"],
    ["en-US", "Usage", "Context diagnostics", "48.71K tokens"],
  ]) {
    await js(
      `window.bosagent.workspace({action:'setLocale',locale:${JSON.stringify(locale)}})`,
    );
    await wait(
      `document.querySelector('.usage-content h1')?.textContent === ${JSON.stringify(title)}`,
    );
    await js("document.querySelector('.usage-tabs button').click()");
    await wait("!!document.querySelector('.token-activity-grid button')");
    await js(
      "Array.from(document.querySelectorAll('.token-activity-grid button')).at(-1).dispatchEvent(new MouseEvent('mouseover', {bubbles:true}))",
    );
    await wait(
      `document.querySelector('.token-activity-tooltip span')?.textContent.trim() === ${JSON.stringify(activityTokens)}`,
    );
    await capture(`heatmap-${locale}`);
    const chineseUnits = locale !== "en-US";
    const total = chineseUnits ? "18.73万" : "187.31K";
    const sessionTokens = chineseUnits ? "3.08万" : "30.8K";
    const modelTokens = chineseUnits ? "5.88万" : "58.8K";
    await wait(
      `document.querySelector('.usage-metric strong')?.textContent === ${JSON.stringify(total)}`,
    );
    await wait(
      `Array.from(document.querySelectorAll('.usage-axis-y')).some(node => node.textContent === ${JSON.stringify(chineseUnits ? "2万" : "20K")})`,
    );
    await js(
      "document.querySelectorAll('.usage-details .usage-segments button')[1].click()",
    );
    await wait(
      `document.querySelector('.usage-model-table .usage-data-row')?.children[1].textContent === ${JSON.stringify(modelTokens)}`,
    );
    const modelExact = await js(
      "document.querySelector('.usage-model-table .usage-data-row').children[1].title.includes('58,800')",
    );
    if (!modelExact) throw new Error(`Missing exact model tokens: ${locale}`);
    await js(
      "document.querySelector('.usage-details .usage-segments button').click()",
    );
    await wait(
      `document.querySelector('.usage-session-table .usage-data-row')?.children[3].textContent === ${JSON.stringify(sessionTokens)}`,
    );
    await js(
      "document.querySelector('.usage-session-table .usage-link').click()",
    );
    await wait(
      `document.querySelector('.usage-drawer-metrics strong')?.textContent === ${JSON.stringify(sessionTokens)}`,
    );
    const detailExact = await js(`(() => {
      const agent = document.querySelector('.usage-list-row strong');
      return agent?.textContent.startsWith(${JSON.stringify(sessionTokens)}) && agent.title.includes('30,800') &&
        document.querySelector('.usage-drawer-call p')?.textContent.includes('7,700');
    })()`);
    if (!detailExact)
      throw new Error(
        `Drawer summary or exact call tokens mismatch: ${locale}`,
      );
    await capture(`summary-detail-${locale}`);
    await js("document.querySelector('.usage-drawer-close').click()");
    await wait("!document.querySelector('.usage-session-dialog[open]')");
    await js(
      `Array.from(document.querySelectorAll('.usage-tabs button')).find(node => node.textContent === ${JSON.stringify(diagnostics)}).click()`,
    );
    await wait(
      "!!document.querySelector('.usage-diagnostics-table .usage-data-row')",
    );
    const fits = await js(`(() => {
      const wrap = document.querySelector('.usage-table-wrap');
      return !document.querySelector('.usage-details table') &&
        wrap.scrollWidth <= wrap.clientWidth + 1 &&
        document.querySelectorAll('.usage-diagnostics-table [role=columnheader]').length === 10;
    })()`);
    if (!fits) throw new Error(`Usage div layout overflow: ${locale}`);
    await capture(`diagnostics-${locale}`);
  }
  process.stdout.write("BOSAGENT_USAGE_SMOKE_OK\n");
}
