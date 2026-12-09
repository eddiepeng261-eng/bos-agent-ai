import { createServer } from "node:http";
import type { BrowserWindow } from "electron";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Every mutation targets the welcome smoke's disposable data root. */
export async function runOnboardingConnectionSmoke(
  window: BrowserWindow,
): Promise<void> {
  const evaluate = (code: string) =>
    window.webContents.executeJavaScript(code, true);
  const wait = async (expression: string) => {
    const found = await evaluate(`new Promise(resolve => {
      const deadline=Date.now()+5000; const check=()=>{
        if (${expression}) return resolve(true);
        if(Date.now()>deadline)return resolve(false);setTimeout(check,30);
      };check();})`);
    if (!found) {
      const diagnostics = await evaluate(`JSON.stringify({
        dialogs: [...document.querySelectorAll('[role="dialog"]')].map(item => item.getAttribute('data-testid')),
        alerts: [...document.querySelectorAll('[data-testid="connection-editor"] [role="alert"]')].map(item => item.textContent),
      })`);
      throw new Error(`Onboarding condition failed: ${expression}; ${diagnostics}`);
    }
  };
  const tabAppearance = () =>
    evaluate(`(() => {
    const tabs = document.querySelector('[data-testid=segment-authorize]').parentElement;
    const values = element => {const style=getComputedStyle(element);return {background:style.backgroundColor,radius:style.borderRadius,padding:style.padding};};
    const label = element => {const style=getComputedStyle(element);return {color:style.color,fontSize:style.fontSize,fontWeight:style.fontWeight};};
    return {tabs:values(tabs),selected:values(tabs.querySelector('button > div')),label:label(tabs.querySelector('button'))};
  })()`);
  const click = async (selector: string) => {
    await wait(
      `document.querySelector(${JSON.stringify(selector)}) && !document.querySelector(${JSON.stringify(selector)}).disabled`,
    );
    await evaluate(
      `document.querySelector(${JSON.stringify(selector)}).click()`,
    );
  };
  // ProviderSelect 的触发器是 HeroUI Button（react-aria onPress），只响应真实指针输入。
  const press = async (selector: string) => {
    window.show();
    window.focus();
    await wait(
      `document.querySelector(${JSON.stringify(selector)}) && !document.querySelector(${JSON.stringify(selector)}).disabled`,
    );
    const point = await evaluate(`(async () => {
      const item = document.querySelector(${JSON.stringify(selector)});
      if (!item) throw new Error('Onboarding control is unavailable: ' + ${JSON.stringify(selector)});
      item.scrollIntoView({block:'center'});
      const deadline = Date.now()+1500; let previous = '';
      while (Date.now()<deadline) {
        await new Promise(resolve=>requestAnimationFrame(resolve));
        const rect = item.getBoundingClientRect(); const point = {x:Math.round(rect.x+rect.width/2),y:Math.round(rect.y+rect.height/2)};
        const position = JSON.stringify(point);
        if (position === previous && item.contains(document.elementFromPoint(point.x,point.y))) return point;
        previous = position;
      }
      throw new Error('Onboarding control is obscured');
    })()`);
    window.webContents.focus();
    window.webContents.sendInputEvent({type:"mouseMove",...point});
    window.webContents.sendInputEvent({type:"mouseDown",button:"left",clickCount:1,...point});
    window.webContents.sendInputEvent({type:"mouseUp",button:"left",clickCount:1,...point});
  };
  let focusedFieldNode: number | undefined;
  const checkFieldFocus = async (selector: string) => {
    window.show();
    window.focus();
    window.webContents.focus();
    window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Tab" });
    window.webContents.sendInputEvent({ type: "keyUp", keyCode: "Tab" });
    await wait("document.hasFocus()");
    // Force the same Chromium pseudo-state used by keyboard focus, independently
    // of the desktop runner's current input modality, as with hover checks above.
    if (focusedFieldNode) {
      await window.webContents.debugger
        .sendCommand("CSS.forcePseudoState", {
          nodeId: focusedFieldNode,
          forcedPseudoClasses: [],
        })
        .catch(() => {});
    }
    const documentNode =
      await window.webContents.debugger.sendCommand("DOM.getDocument");
    const inputNode = await window.webContents.debugger.sendCommand(
      "DOM.querySelector",
      { nodeId: documentNode.root.nodeId, selector },
    );
    focusedFieldNode = inputNode.nodeId;
    await window.webContents.debugger.sendCommand("CSS.forcePseudoState", {
      nodeId: inputNode.nodeId,
      forcedPseudoClasses: ["focus", "focus-visible"],
    });
    const result = await evaluate(`(() => {
      const input=document.querySelector(${JSON.stringify(selector)});input.focus();input.scrollIntoView({block:'center'});
      const style=getComputedStyle(input), rect=input.getBoundingClientRect();
      const extent=parseFloat(style.outlineWidth)+parseFloat(style.outlineOffset);
      const clipped=[];
      for(let ancestor=input.parentElement;ancestor;ancestor=ancestor.parentElement) {
        const css=getComputedStyle(ancestor), box=ancestor.getBoundingClientRect();
        if(/auto|scroll|hidden|clip/.test(css.overflowX) && (rect.left-extent<box.left+ancestor.clientLeft-0.5 || rect.right+extent>box.left+ancestor.clientLeft+ancestor.clientWidth+0.5))clipped.push(ancestor.className);
        if(/auto|scroll|hidden|clip/.test(css.overflowY) && (rect.top-extent<box.top+ancestor.clientTop-0.5 || rect.bottom+extent>box.top+ancestor.clientTop+ancestor.clientHeight+0.5))clipped.push(ancestor.className);
      }
      return {focused:document.activeElement===input,visible:input.matches(':focus-visible'),extent,clipped};
    })()`);
    if (
      !result.focused ||
      result.extent < 5 ||
      result.clipped.length
    )
      throw new Error(
        `Field focus is clipped: ${JSON.stringify({ selector, ...result })}`,
      );
  };
  const fill = async (selector: string, value: string) => {
    await evaluate(`(()=>{const input=document.querySelector(${JSON.stringify(selector)});
      if(!input)throw new Error('Missing onboarding input');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(value)});
      input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  };
  const capture = async (name: string) => {
    const directory = process.env.BOSAGENT_UI_SCREENSHOTS_DIR;
    if (!directory) return;
    await evaluate(
      "document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))",
    );
    await evaluate("new Promise(resolve => setTimeout(resolve, 450))");
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, `${name}.png`),
      (await window.webContents.capturePage()).toPNG(),
    );
  };
  const captureStep = async (name: string) => {
    const directory = process.env.BOSAGENT_UI_SCREENSHOTS_DIR;
    if (!directory) return;
    await mkdir(join(directory, name), { recursive: true });
    for (let frame = 0; frame < 12; frame++) {
      await writeFile(
        join(directory, name, `${frame}.png`),
        (await window.webContents.capturePage()).toPNG(),
      );
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };
  const requests: string[] = [];
  let slowStarted!: () => void;
  const slowRequest = new Promise<void>((resolve) => {
    slowStarted = resolve;
  });
  const server = createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/v1/models") {
      await new Promise((resolve) => setTimeout(resolve, 250));
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Authentication failed" }));
      return;
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    const parsed = JSON.parse(body);
    if (
      !["/v1/chat/completions", "/v1/updated/chat/completions", "/v1/rejected/chat/completions"].includes(req.url ?? "") ||
      !["fixture-model", "updated-model"].includes(parsed.model) ||
      parsed.tools ||
      parsed.messages?.length !== 1
    )
      return res.writeHead(400).end();
    requests.push(req.headers.authorization ?? "");
    if (req.headers.authorization === "Bearer bad-key" || req.url === "/v1/rejected/chat/completions")
      return res
        .writeHead(401, { "Content-Type": "application/json" })
        .end(JSON.stringify({ error: "private upstream detail" }));
    if (req.headers.authorization === "Bearer slow-key") {
      slowStarted();
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: "OK" } }] }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    if (process.env.BOSAGENT_REDUCED_MOTION === "1") {
      window.webContents.debugger.attach("1.3");
      await window.webContents.debugger.sendCommand(
        "Emulation.setEmulatedMedia",
        {
          features: [{ name: "prefers-reduced-motion", value: "reduce" }],
        },
      );
    }
    if (!window.webContents.debugger.isAttached())
      window.webContents.debugger.attach("1.3");
    await window.webContents.debugger.sendCommand("Page.enable");
    await window.webContents.debugger.sendCommand("DOM.enable");
    await window.webContents.debugger.sendCommand("CSS.enable");
    const bootRecorder = await window.webContents.debugger.sendCommand(
      "Page.addScriptToEvaluateOnNewDocument",
      {
        source: `
      window.__bootTrace = { sawWelcome: false, sawStatus: false, heroReplaced: false, heroMoved: false, heroFaded: false, checkStartedAt: null, startShownAt: null, logoAt: null, titleAt: null, descriptionAt: null };
      let firstHero, firstRect;
      const sample = () => {
        const hero = document.querySelector('[data-welcome-part="hero"]');
        if (hero) {
          window.__bootTrace.sawWelcome = true;
          const checking = !!document.querySelector('[data-testid="startup-status"]');
          window.__bootTrace.sawStatus ||= checking;
          if (checking) window.__bootTrace.checkStartedAt ??= performance.now();
          else if (document.querySelector('[data-testid="first-launch-welcome"] button:not(:disabled)')) window.__bootTrace.startShownAt ??= performance.now();
          const title = hero.querySelector('.welcome-title-char');
          const description = hero.querySelector('.welcome-description-char');
          if (title && description) {
            if (Number(getComputedStyle(hero.querySelector('[data-hero-logo]')).opacity) > 0.1) window.__bootTrace.logoAt ??= performance.now();
            if (Number(getComputedStyle(title).opacity) > 0.1) window.__bootTrace.titleAt ??= performance.now();
            if (Number(getComputedStyle(description).opacity) > 0.1) window.__bootTrace.descriptionAt ??= performance.now();
          }
          const rect = hero.getBoundingClientRect();
          if (!firstHero) { firstHero = hero; firstRect = rect; }
          else {
            window.__bootTrace.heroReplaced ||= firstHero !== hero;
            window.__bootTrace.heroMoved ||= Math.abs(firstRect.y - rect.y) > 1;
          }
          for (let node = hero; node; node = node.parentElement) {
            window.__bootTrace.heroFaded ||= Number(getComputedStyle(node).opacity) < 0.98;
          }
        }
      };
      new MutationObserver(sample).observe(document, { childList: true, subtree: true, attributes: true });
      const frame = () => { sample(); requestAnimationFrame(frame); }; requestAnimationFrame(frame);
    `,
      },
    );
    const reload = async () => {
      const loaded = new Promise<void>((resolve) =>
        window.webContents.once("did-finish-load", resolve),
      );
      window.webContents.reload();
      await loaded;
    };
    await evaluate("window.location.hash='/onboarding/welcome'");
    await reload();
    await wait(
      `document.querySelector('[data-testid="first-launch-welcome"] button:not(:disabled)') && !document.querySelector('[data-testid="startup-status"]')`,
    );
    const bootTrace = await evaluate("window.__bootTrace");
    if (
      !bootTrace.sawStatus ||
      bootTrace.startShownAt - bootTrace.checkStartedAt < 950 ||
      bootTrace.heroReplaced ||
      bootTrace.heroMoved ||
      bootTrace.heroFaded
    )
      throw new Error(
        `Welcome bootstrap must retain its visible hero: ${JSON.stringify(bootTrace)}`,
      );
    if (
      process.env.BOSAGENT_REDUCED_MOTION !== "1" &&
      !(
        bootTrace.logoAt !== null &&
        bootTrace.titleAt !== null &&
        bootTrace.descriptionAt !== null &&
        bootTrace.logoAt < bootTrace.titleAt &&
        bootTrace.titleAt < bootTrace.descriptionAt
      )
    )
      throw new Error(
        `Welcome entrance order must be logo, title, description: ${JSON.stringify(bootTrace)}`,
      );
    for (const locale of ["zh-CN", "en-US"]) {
      const welcomeTitle = locale === "zh-CN"
        ? "自由行动。 安全为本。愉悦探索。"
        : "Act Freely. Secure at the Core. Explore with Joy.";
      await evaluate(
        `window.bosagent.workspace({action:"setLocale",locale:${JSON.stringify(locale)}})`,
      );
      await wait(`document.documentElement.lang === ${JSON.stringify(locale)}`);
      for (const theme of ["light", "dark"]) {
        await window.webContents.debugger.sendCommand(
          "Emulation.setEmulatedMedia",
          {
            features: [
              { name: "prefers-color-scheme", value: theme },
              {
                name: "prefers-reduced-motion",
                value:
                  process.env.BOSAGENT_REDUCED_MOTION === "1"
                    ? "reduce"
                    : "no-preference",
              },
            ],
          },
        );
        await wait(
          `document.documentElement.dataset.theme === ${JSON.stringify(theme)}`,
        );
        await evaluate("new Promise(resolve => setTimeout(resolve, 1000))");
        const appearance = await evaluate(`(() => {
          const frame = document.querySelector('[data-testid="first-launch-welcome"]');
          const gradient = frame.querySelector('.gradient-text__content');
          const button = frame.querySelector('button[data-testid="welcome-start"]');
          return { bg: getComputedStyle(frame).backgroundColor, gradient: getComputedStyle(gradient).backgroundImage, canvas: !!button.querySelector('canvas'), arrow: !!button.querySelector('svg'), glyphGradient: gradient.querySelector(".welcome-emphasis-char") ? getComputedStyle(gradient.querySelector(".welcome-emphasis-char")).backgroundImage : getComputedStyle(gradient).backgroundImage, label: frame.querySelector('h1').getAttribute('aria-label') };
        })()`);
        if (
          !appearance.gradient.includes("gradient") ||
          appearance.canvas ||
          !appearance.arrow ||
          !appearance.glyphGradient.includes("gradient") ||
          appearance.label !== welcomeTitle
        )
          throw new Error(
            `Welcome effects missing in ${theme}/${locale}: ${JSON.stringify(appearance)}`,
          );
        if (theme === "dark" && appearance.bg === "rgb(255, 255, 255)")
          throw new Error("Welcome remains white in dark theme");
        const gradientBefore = await evaluate(
          `document.querySelector('.gradient-text').style.getPropertyValue('--gt-gradient')`,
        );
        await evaluate("new Promise(resolve => setTimeout(resolve, 450))");
        const gradientAfter = await evaluate(
          `document.querySelector('.gradient-text').style.getPropertyValue('--gt-gradient')`,
        );
        if (
          (gradientBefore !== gradientAfter) !==
          (process.env.BOSAGENT_REDUCED_MOTION !== "1")
        )
          throw new Error(
            `Welcome gradient animation did not respect motion preference in ${theme}`,
          );
        const buttonStyles = () =>
          evaluate(`(() => {
          const button = document.querySelector('button[data-testid="welcome-start"]');
          return { background: getComputedStyle(button).backgroundColor };
        })()`);
        const idle = await buttonStyles();
        const documentNode =
          await window.webContents.debugger.sendCommand("DOM.getDocument");
        const buttonNode = await window.webContents.debugger.sendCommand(
          "DOM.querySelector",
          {
            nodeId: documentNode.root.nodeId,
            selector: 'button[data-testid="welcome-start"]',
          },
        );
        const forceState = async (states: string[]) => {
          await window.webContents.debugger.sendCommand(
            "CSS.forcePseudoState",
            { nodeId: buttonNode.nodeId, forcedPseudoClasses: states },
          );
          await evaluate("new Promise(resolve => setTimeout(resolve, 220))");
        };
        await forceState(["hover"]);
        const hover = await buttonStyles();
        await forceState(["hover", "active"]);
        const active = await buttonStyles();
        const expectedPressed =
          theme === "dark"
            ? await evaluate(`(() => {
          const sample=document.createElement('span');sample.style.background='var(--action-pressed)';document.body.append(sample);
          const value=getComputedStyle(sample).backgroundColor;sample.remove();return value;
        })()`)
            : undefined;
        if (
          idle.background === hover.background ||
          (expectedPressed
            ? active.background !== expectedPressed
            : hover.background === active.background)
        )
          throw new Error(
            `Welcome button states are missing in ${theme}: ${JSON.stringify({ idle, hover, active })}`,
          );
        await forceState([]);
        await capture(`welcome-${theme}-${locale}`);
      }
    }
    await evaluate(
      'window.bosagent.workspace({action:"setLocale",locale:"zh-CN"})',
    );
    await wait(`document.documentElement.lang === "zh-CN"`);
    await window.webContents.debugger.sendCommand(
      "Emulation.setEmulatedMedia",
      {
        features: [
          { name: "prefers-color-scheme", value: "light" },
          {
            name: "prefers-reduced-motion",
            value:
              process.env.BOSAGENT_REDUCED_MOTION === "1"
                ? "reduce"
                : "no-preference",
          },
        ],
      },
    );
    await evaluate(`(() => {
      window.__welcomeExit = { heroMoved: false, actionsFaded: false };
      const deadline = performance.now() + 2000;
      const sample = () => {
        const stage = document.querySelector('[data-startup-stage="welcome"][data-exiting="true"]');
        if (stage) {
          const hero = getComputedStyle(stage.querySelector('[data-welcome-part="hero"]'));
          const actions = getComputedStyle(stage.querySelector('[data-welcome-part="actions"]'));
          window.__welcomeExit.heroMoved ||= hero.transform !== 'none';
          window.__welcomeExit.actionsFaded ||= Number(actions.opacity) < 0.98;
        }
        if (performance.now() < deadline) requestAnimationFrame(sample);
      };
      sample();
    })()`);
    await click('[data-testid="first-launch-welcome"] button');
    await wait(
      `document.querySelector('[data-startup-stage="welcome"][data-exiting="true"][inert]')`,
    );
    if (
      await evaluate(
        "!!document.querySelector('[data-testid=connect-ai-page]')",
      )
    )
      throw new Error("AI setup mounted before the welcome exit completed");
    await captureStep("1-to-2");
    await wait(
      `document.querySelector('[data-startup-stage="ai"][data-entered="true"]')`,
    );
    const welcomeExit = await evaluate("window.__welcomeExit");
    if (
      !welcomeExit.actionsFaded ||
      (process.env.BOSAGENT_REDUCED_MOTION !== "1" && !welcomeExit.heroMoved)
    )
      throw new Error("Welcome content did not perform its exit animation");
    await reload();
    await wait(
      `document.querySelector('.phone-setup-own-key') && !document.querySelector('.phone-setup-own-key').closest('[inert]')`,
    );
    await click(".phone-setup-own-key");
    await wait(
      `document.querySelector('[data-testid="connect-ai-page"]') && !document.querySelector('[data-testid="connect-ai-page"]').closest('[inert]')`,
    );
    if (await evaluate("window.__bootTrace.sawWelcome"))
      throw new Error("Reload flashed welcome on AI setup");
    const startupTabs = await tabAppearance();
    if (
      startupTabs.tabs.background !== "rgb(232, 232, 232)" ||
      startupTabs.selected.background !== "rgb(255, 255, 255)"
    )
      throw new Error(
        "Startup tabs are missing the new card presentation",
      );
    await capture("startup-connect-card");
    if (
      await evaluate(
        "!!document.querySelector('#official-model, [data-testid=connect-ai-page] details')",
      )
    )
      throw new Error(
        "Official API Key setup still exposes advanced model settings",
      );
    await press('[data-testid="official-provider-select"]');
    await click('[data-testid="official-provider-zhipu"]');
    await wait(
      "document.querySelector('[data-testid=save-official-key-zhipu]')",
    );
    if (!(await evaluate(`(() => {
      const button = document.querySelector('.connect-ai-footer [data-testid="save-official-key-zhipu"]');
      return button?.form === document.querySelector('.connect-ai-panel form');
    })()`)))
      throw new Error("Official submit must stay associated with its form");
    if (
      await evaluate(
        "!!document.querySelector('#official-model, [data-testid=connect-ai-page] details')",
      )
    )
      throw new Error("GLM setup still exposes advanced model settings");
    await capture("official-glm-key");
    await press('[data-testid="official-provider-select"]');
    await click('[data-testid="official-provider-anthropic"]');
    const officialKey =
      '[data-testid="connect-ai-page"] input[type="password"]';
    await fill(officialKey, "unsubmitted-key");
    await evaluate(
      `document.querySelector('[data-testid="connect-ai-page"] button[aria-label="Show API key"], [data-testid="connect-ai-page"] button[aria-label="显示 API Key"]').click()`,
    );
    await press('[data-testid="official-provider-select"]');
    await click('[data-testid="official-provider-deepseek"]');
    await wait(
      `document.querySelector(${JSON.stringify(officialKey)})?.value === ''`,
    );
    await click('[data-testid="segment-manual"]');
    await press('[data-testid="relay-preset-select"]');
    await click('[data-testid="relay-preset-custom"]');
    const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
    await fill("#relay-base-url", baseUrl);
    await fill("#relay-model-id", "fixture-model");
    await fill("#relay-api-key", "bad-key");
    const reduced = await evaluate(
      "matchMedia('(prefers-reduced-motion: reduce)').matches",
    );
    if (process.env.BOSAGENT_REDUCED_MOTION === "1" && !reduced)
      throw new Error("Reduced motion emulation did not apply");
    for (let attempt = 0; attempt < 3; attempt++) {
      const geometry = await evaluate(`new Promise(resolve => {
        const selectors = ['#relay-model-id', '[data-testid="relay-fetch-models"]', '[data-testid="relay-submit-button"]', '[data-testid="connect-ai-skip"]'];
        const read = () => selectors.flatMap(selector => {
          const r = document.querySelector(selector).getBoundingClientRect();
          return [r.x, r.y, r.width, r.height];
        });
        const before = read();
        const existingToasts = new Set(document.querySelectorAll('[data-slot="toast"]'));
        let moved = false;
        let sawLoading = false;
        let sawFeedback = false;
        const deadline = performance.now() + 1100;
        const track = () => {
          const current = read();
          sawLoading ||= document.querySelector('[data-testid="relay-fetch-models"]').getAttribute('aria-busy') === 'true';
          sawFeedback ||= [...document.querySelectorAll('[data-slot="toast"]')].some(el => !existingToasts.has(el));
          moved ||= current.some((value, index) => Math.abs(value - before[index]) > 0.5);
          return current;
        };
        const observer = new MutationObserver(track);
        observer.observe(document.body, { attributes: true, childList: true, subtree: true });
        const sample = () => {
          const current = track();
          if (performance.now() < deadline) requestAnimationFrame(sample);
          else {
            observer.disconnect();
            resolve({ moved, before, after: current, sawLoading, sawFeedback });
          }
        };
        document.querySelector('[data-testid="relay-fetch-models"]').click();
        sample();
      })`);
      if (geometry.moved)
        throw new Error(
          `Model feedback moved the form: ${JSON.stringify(geometry)}`,
        );
      if (!geometry.sawLoading || !geometry.sawFeedback)
        throw new Error(
          `Model loading and toast feedback were not exercised: ${JSON.stringify(geometry)}`,
        );
    }
    await capture("catalog-feedback");
    await evaluate(`(() => {
      window.__toastFrames = [];
      const deadline = performance.now() + 5500;
      const sample = () => {
        const heading = document.querySelector('[data-testid="connect-ai-page"] h1').getBoundingClientRect();
        window.__toastFrames.push({
          heading: [heading.x, heading.y, heading.width],
          toastCount: document.querySelectorAll('[data-slot="toast"]').length,
        });
        if (performance.now() < deadline) requestAnimationFrame(sample);
      };
      sample();
    })()`);
    await click('[data-testid="relay-submit-button"]');
    await wait(
      `document.querySelector('[data-testid="connect-ai-page"] [role="alert"]')`,
    );
    const failed = await evaluate("window.bosagent.auth({action:'list'})");
    await wait(
      `document.querySelector('[data-slot="toast"]')?.textContent.includes('API Key')`,
    );
    const toastAppearance = await evaluate(`(() => {
      const toast = document.querySelector('[data-slot="toast"]');
      const region = toast.closest('[data-slot="toast-region"]');
      const reference = document.createElement('div');
      reference.style.boxShadow = 'var(--overlay-shadow)';
      region.append(reference);
      const actual = getComputedStyle(toast).boxShadow;
      const expected = getComputedStyle(reference).boxShadow;
      reference.remove();
      const bounds = region.getBoundingClientRect();
      return { actual, expected, center: bounds.x + bounds.width / 2, viewport: innerWidth };
    })()`);
    if (toastAppearance.actual !== toastAppearance.expected)
      throw new Error(
        `Toast shadow differs from HeroUI token: ${JSON.stringify(toastAppearance)}`,
      );
    if (Math.abs(toastAppearance.center - toastAppearance.viewport / 2) > 1)
      throw new Error("Toast is not horizontally centered");
    await capture("toast-error");
    await evaluate("new Promise(resolve => setTimeout(resolve, 5500))");
    const toastFrames = await evaluate("window.__toastFrames");
    const firstHeading = toastFrames[0].heading;
    if (
      toastFrames.some(
        (frame: { heading: number[] }) =>
          Math.abs(frame.heading[0] - firstHeading[0]) > 0.5 ||
          Math.abs(frame.heading[2] - firstHeading[2]) > 0.5,
      )
    )
      throw new Error("Feedback changed the page's horizontal layout");
    if (
      !toastFrames.some(
        (frame: { toastCount: number }) => frame.toastCount > 0,
      ) ||
      toastFrames.at(-1).toastCount !== 0
    )
      throw new Error("Toast appearance and dismissal were not exercised");
    await evaluate("delete window.__toastFrames");
    if (failed.providers.some((row: { custom: boolean }) => row.custom))
      throw new Error("Failed verification saved a connection");
    if (
      await evaluate(
        "document.body.textContent.includes('private upstream detail')",
      )
    )
      throw new Error("Private upstream error leaked");
    await fill("#relay-api-key", "good-key");
    await click('[data-testid="relay-submit-button"]');
    await wait(
      `document.querySelector('[data-startup-stage="onboarding"][data-exiting="true"][inert]')`,
    );
    await captureStep("2-to-3");
    await wait(
      `document.querySelector('[data-startup-stage="workspace"][data-entered="true"] [data-testid="workspace-root"]')`,
    );
    await wait(
      `[...document.querySelectorAll('[data-slot="toast"]')].some(item=>item.textContent.includes('AI 配置成功') || item.textContent.includes('AI setup completed'))`,
    );
    await capture("toast-success");
    const workspace = await evaluate(
      "window.bosagent.workspace({action:'list'})",
    );
    if (!workspace.onboarding.completed || workspace.sessions.length)
      throw new Error(
        "Connection did not finish onboarding or created history",
      );
    await evaluate('window.__resetOnboarding("ai")');
    await click(".phone-setup-own-key");
    await wait(`document.querySelector('[data-testid="connect-ai-page"]')`);
    if (
      await evaluate(
        "!!document.querySelector('[data-testid=connect-ai-continue]')",
      )
    )
      throw new Error("Redundant Continue action remains");
    await click('[data-testid="segment-manual"]');
    await press('[data-testid="relay-preset-select"]');
    await click('[data-testid="relay-preset-custom"]');
    await fill("#relay-base-url", baseUrl);
    await fill("#relay-model-id", "fixture-model");
    await fill("#relay-api-key", "slow-key");
    await click('[data-testid="relay-submit-button"]');
    await wait(`document.querySelector('[data-testid="connection-cancel"]')`);
    if (
      await evaluate(
        "document.querySelectorAll('[data-testid=connection-cancel]').length !== 1 || document.querySelector('[data-testid=connection-progress-alert] button') !== null",
      )
    )
      throw new Error("Duplicate connection operations");
    let slowTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        slowRequest,
        new Promise<never>((_resolve, reject) => {
          slowTimer = setTimeout(
            () => reject(new Error("Slow probe never reached fixture")),
            3000,
          );
        }),
      ]);
    } finally {
      clearTimeout(slowTimer);
    }
    await click('[data-testid="connection-cancel"]');
    await wait(
      `!document.querySelector('[data-testid="connection-cancel"]') && !document.querySelector('[data-testid="relay-submit-button"]').disabled && !document.querySelector('[data-testid="connect-ai-skip"]').disabled`,
    );
    await wait(
      `[...document.querySelectorAll('[data-slot="toast"]')].some(item=>/已取消连接|Connection cancelled/.test(item.textContent))`,
    );
    const cancelled = await evaluate("window.bosagent.auth({action:'list'})");
    if (
      cancelled.providers.filter((row: { custom: boolean }) => row.custom)
        .length !== 1
    )
      throw new Error("Cancellation saved a connection");
    window.setSize(760, 560);
    await evaluate(
      "document.querySelector('[data-testid=connect-ai-skip]').scrollIntoView({block:'end'})",
    );
    const skipReachable = await evaluate(`(() => {
      const button=document.querySelector('[data-testid=connect-ai-skip]');
      const rect=button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2));
    })()`);
    if (!skipReachable)
      throw new Error("Toast obscures the onboarding skip action");
    await capture("onboarding-small");
    await click('[data-testid="connect-ai-skip"]');
    await wait(`document.querySelector('[data-testid="workspace-root"]')`);
    await wait(
      `[...document.querySelectorAll('[data-slot="toast"]')].some(item=>/已跳过 AI 配置|AI setup skipped/.test(item.textContent))`,
    );
    for (const [path, selector] of [
      ["/", '[data-testid="workspace-root"]'],
      ["/settings/general", '[data-testid="settings-root"]'],
      ["/mobile-binding", '[data-testid="workspace-root"]'],
      ["/scheduled", '[data-testid="scheduled-page"]'],
    ]) {
      await evaluate(`window.location.hash=${JSON.stringify(path)}`);
      await reload();
      await wait(
        `!document.querySelector('[data-testid="route-loading"]') && document.querySelector(${JSON.stringify(selector)})`,
      );
      if (await evaluate("window.__bootTrace.sawWelcome"))
        throw new Error(`Reload flashed welcome on ${path}`);
    }
    if (requests.length !== 3)
      throw new Error("Connection check made unexpected extra requests");
    // Settings uses the same verifier after Skip, without reopening onboarding.
    const original = cancelled.providers.find(
      (row: { custom: boolean }) => row.custom,
    );
    await evaluate(
      `window.bosagent.auth({action:'deleteCustomProvider',providerId:${JSON.stringify(original.providerId)}})`,
    );
    window.setSize(1200, 820);
    await evaluate("window.location.hash='/'");
    await reload();
    await wait(`document.querySelector('[data-testid="workspace-root"]')`);
    await evaluate(
      `(() => {const button=[...document.querySelectorAll('button')].find(item=>/配置模型与凭据|Configure models & credentials/.test(item.getAttribute('aria-label') ?? ''));if(!button)throw new Error('Missing composer configuration entry');button.click();})()`,
    );
    await wait(
      `document.querySelector('[data-testid="connections-empty"]') && location.hash==='#/settings/model'`,
    );
    await capture("settings-connections-empty");
    await click('[data-testid="connection-add"]');
    await wait(`document.querySelector('[data-testid="connection-editor"]')`);
    if (
      await evaluate(
        "!!document.querySelector('[data-testid=connect-ai-skip]')",
      )
    )
      throw new Error("Settings editor inherited onboarding navigation");
    const settingsTabs = await tabAppearance();
    if (
      settingsTabs.tabs.background !== "rgb(235, 235, 235)" ||
      settingsTabs.selected.background !== startupTabs.selected.background
    )
      throw new Error(
        `Settings tabs changed with onboarding: ${JSON.stringify(settingsTabs)}`,
      );
    process.stdout.write(
      "BOSAGENT_CONNECTION_TABS_STYLE_OK startup=card settings=original tracks=gray pills=white\n",
    );
    await capture("settings-connections-official");
    await click('[data-testid="segment-manual"]');
    await press('[data-testid="relay-preset-select"]');
    await click('[data-testid="relay-preset-custom"]');
    const dialogWidth = await evaluate(
      "document.querySelector('[data-testid=connection-editor]').getBoundingClientRect().width",
    );
    if (Math.abs(dialogWidth - 520) > 1)
      throw new Error(`Connection editor width differs: ${dialogWidth}`);
    await checkFieldFocus("#relay-base-url");
    await capture("settings-connection-focus");
    await checkFieldFocus("#relay-api-key");
    await checkFieldFocus("#relay-model-id");
    await fill("#relay-base-url", baseUrl);
    await fill("#relay-model-id", "fixture-model");
    await fill("#relay-api-key", "bad-key");
    await click('[data-testid="relay-submit-button"]');
    await wait(
      `document.querySelector('[data-testid="connection-editor"] [role="alert"]')`,
    );
    if (
      await evaluate(
        "document.querySelector('#relay-api-key').value !== 'bad-key'",
      )
    )
      throw new Error("Settings failure cleared the input");
    const failedSettings = await evaluate(
      "window.bosagent.auth({action:'list'})",
    );
    if (failedSettings.providers.some((row: { custom: boolean }) => row.custom))
      throw new Error("Settings saved failed verification");
    await fill("#relay-api-key", "good-key");
    await click('[data-testid="relay-submit-button"]');
    await wait(
      `!document.querySelector('[data-testid="connection-editor"]') && document.querySelector('[data-testid="connections-list"]')`,
    );
    const savedSettings = await evaluate(
      "window.bosagent.auth({action:'list'})",
    );
    const saved = savedSettings.providers.find(
      (row: { custom: boolean }) => row.custom,
    );
    if (!saved || saved.models[0]?.id !== "fixture-model")
      throw new Error("Settings connection did not persist a verified model");
    await capture("settings-connections-list");
    await evaluate(
      `(() => {const button=document.querySelector('[data-testid=settings-root] .settings-back');if(!button)throw new Error('Missing return action');button.click();})()`,
    );
    await wait(`document.querySelector('[data-testid="workspace-root"]')`);
    if (
      await evaluate(
        `[...document.querySelectorAll('button')].some(item=>/配置模型与凭据|Configure models & credentials/.test(item.getAttribute('aria-label') ?? ''))`,
      )
    )
      throw new Error("Verified connection did not restore the composer model");
    await evaluate("window.location.hash='/settings/model'");
    await wait(`document.querySelector('[data-testid="connections-list"]')`);
    await click(`[data-testid="connection-edit-${saved.providerId}"]`);
    await wait(`document.querySelector('#relay-base-url')`);
    if (
      await evaluate(
        `document.querySelector('#relay-base-url').value !== ${JSON.stringify(baseUrl)} || document.querySelector('#relay-model-id').value !== 'fixture-model' || document.querySelector('#relay-api-key').value !== ''`,
      )
    )
      throw new Error(
        "Editor failed to restore metadata or exposed a saved credential",
      );
    await capture("settings-connections-edit");
    if (
      await evaluate(
        `document.querySelector('#relay-api-key').placeholder !== '已配置，输入新值可替换' || document.querySelector('[data-testid="relay-submit-button"]').disabled`,
      )
    )
      throw new Error(
        "Configured relay edit requires a replacement key or has the wrong placeholder",
      );
    await fill("#relay-model-id", "updated-model");
    await fill("#relay-base-url", `${baseUrl}/rejected`);
    await click('[data-testid="relay-submit-button"]');
    await wait(`document.querySelector('[data-testid="connection-editor"] [role="alert"]')`);
    const rejectedEdit = await evaluate("window.bosagent.auth({action:'list'})");
    if (rejectedEdit.providers.find((row: { providerId: string }) => row.providerId === saved.providerId)?.baseUrl !== baseUrl)
      throw new Error("Failed endpoint verification changed the saved configuration");
    await fill("#relay-base-url", `${baseUrl}/updated`);
    await click('[data-testid="relay-submit-button"]');
    await wait(`!document.querySelector('[data-testid="connection-editor"]')`);
    const editedSettings = await evaluate(
      "window.bosagent.auth({action:'list'})",
    );
    const customRows = editedSettings.providers.filter(
      (row: { custom: boolean }) => row.custom,
    );
    if (
      customRows.length !== 1 ||
      customRows[0].providerId !== saved.providerId ||
      customRows[0].baseUrl !== `${baseUrl}/updated` ||
      !customRows[0].models.some(
        (model: { id: string }) => model.id === "updated-model",
      )
    )
      throw new Error("Editing created a duplicate configuration");
    if (requests.at(-1) !== "Bearer good-key")
      throw new Error("Empty-key edit did not reuse the saved credential");
    await click(`[data-testid="connection-edit-${saved.providerId}"]`);
    await fill("#relay-api-key", "replacement-key");
    await click('[data-testid="relay-submit-button"]');
    await wait(`!document.querySelector('[data-testid="connection-editor"]')`);
    await click(`[data-testid="connection-edit-${saved.providerId}"]`);
    await click('[data-testid="relay-submit-button"]');
    await wait(`!document.querySelector('[data-testid="connection-editor"]')`);
    if (requests.at(-1) !== "Bearer replacement-key")
      throw new Error("Edited credential was not replaced or reused");
    process.stdout.write("BOSAGENT_SETTINGS_SAVED_KEY_SMOKE_OK empty-key=model-and-url-edit failed-url=original-retained replacement=reused\n");
    await click(`[data-testid="connection-edit-${saved.providerId}"]`);
    await fill("#relay-api-key", "slow-key");
    await click('[data-testid="relay-submit-button"]');
    await wait(`document.querySelector('[data-testid="connection-cancel"]')`);
    await click('[data-testid="connection-editor-close"]');
    await click('[data-testid="connection-discard-dialog"] .btn-primary');
    await wait(`!document.querySelector('[data-testid="connection-editor"]')`);
    const afterCancel = await evaluate("window.bosagent.auth({action:'list'})");
    if (
      afterCancel.providers.filter((row: { custom: boolean }) => row.custom)
        .length !== 1
    )
      throw new Error("Closing a pending edit changed saved configuration");
    await reload();
    await wait(`document.querySelector('[data-testid="connections-list"]')`);
    if (await evaluate("window.__bootTrace.sawWelcome"))
      throw new Error("Settings reload reopened startup");
    await evaluate(
      "window.bosagent.workspace({action:'setLocale',locale:'en-US'})",
    );
    await evaluate(
      "window.bosagent.workspace({action:'setTheme',theme:'dark'})",
    );
    await window.webContents.debugger.sendCommand(
      "Emulation.setEmulatedMedia",
      {
        features: [
          { name: "prefers-color-scheme", value: "dark" },
          {
            name: "prefers-reduced-motion",
            value:
              process.env.BOSAGENT_REDUCED_MOTION === "1"
                ? "reduce"
                : "no-preference",
          },
        ],
      },
    );
    await reload();
    await wait(
      `document.documentElement.lang==='en-US' && document.documentElement.classList.contains('dark') && document.querySelector('[data-testid="connections-list"]')`,
    );
    await click('[data-testid="connection-add"]');
    await capture("settings-connections-official-dark");
    await click('[data-testid="connection-editor-close"]');
    await click(`[data-testid="connection-edit-${saved.providerId}"]`);
    await wait(
      `document.querySelector('#relay-api-key')?.placeholder === 'Configured; enter a new value to replace'`,
    );
    window.setSize(760, 560);
    await checkFieldFocus("#relay-base-url");
    await capture("settings-connections-small-dark");
    await checkFieldFocus("#relay-api-key");
    await checkFieldFocus("#relay-model-id");
    const editorBounds = await evaluate(
      `(() => {const dialog=document.querySelector('[data-testid=connection-editor]');const rect=dialog.getBoundingClientRect();return {left:rect.left,right:rect.right,top:rect.top,bottom:rect.bottom,width:innerWidth,height:innerHeight,overflow:dialog.scrollHeight>dialog.clientHeight};})()`,
    );
    if (
      editorBounds.left < 0 ||
      editorBounds.right > editorBounds.width ||
      editorBounds.top < 0 ||
      editorBounds.bottom > editorBounds.height
    )
      throw new Error("Connection editor overflows the small window");
    await click('[data-testid="connection-editor-close"]');
    window.setSize(1200, 820);
    await click(`[data-testid="connection-delete-${saved.providerId}"]`);
    await click('[data-testid="connection-delete-confirm"]');
    await wait(`document.querySelector('[data-testid="connections-empty"]')`);
    const finalWorkspace = await evaluate(
      "window.bosagent.workspace({action:'list'})",
    );
    if (finalWorkspace.sessions.length || !finalWorkspace.onboarding.completed)
      throw new Error(
        "Settings configuration changed onboarding or created sessions",
      );
    process.stdout.write(
      "BOSAGENT_SETTINGS_CONNECTION_SMOKE_OK skip composer-entry empty official relay failure retry save edit-identity close-cancel reload delete small-dark en-zh workspace-ready focus-unclipped width=520 no-session\n",
    );
    await window.webContents.debugger.sendCommand(
      "Page.removeScriptToEvaluateOnNewDocument",
      { identifier: bootRecorder.identifier },
    );
    process.stdout.write(
      "BOSAGENT_ONBOARDING_CONNECTION_SMOKE_OK key-switch failure retry success edit cancel skip reload\n",
    );
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
