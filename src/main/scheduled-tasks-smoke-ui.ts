import assert from "node:assert/strict";
import type { BrowserWindow } from "electron";

export const test = (id: string) => `[data-testid="${id}"]`;
export const element = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`;

export async function scheduledWait(
  window: BrowserWindow,
  expression: string,
): Promise<void> {
  await window.webContents.executeJavaScript(
    `new Promise((resolve,reject)=>{const end=Date.now()+30000;const check=async()=>{try{if(await (${expression}))return resolve(true)}catch{}if(Date.now()>end)return reject(new Error('Scheduled control did not settle: '+${JSON.stringify(expression)}));setTimeout(check,50)};check()})`,
  );
}

export async function scheduledClick(
  window: BrowserWindow,
  selector: string,
): Promise<void> {
  await scheduledWait(
    window,
    `document.querySelector(${JSON.stringify(selector)}) && !document.querySelector(${JSON.stringify(selector)}).disabled`,
  );
  await window.webContents.executeJavaScript(
    `document.querySelector(${JSON.stringify(selector)}).click()`,
    true,
  );
}

export async function scheduledField(
  window: BrowserWindow,
  selector: string,
  value: string,
): Promise<void> {
  await scheduledWait(
    window,
    `document.querySelector(${JSON.stringify(selector)})`,
  );
  const kind = await window.webContents.executeJavaScript(`document.querySelector(${JSON.stringify(selector)}).dataset.pickerKind`);
  if (kind) {
    await scheduledClick(window, selector);
    await scheduledWait(window, "document.querySelector('[data-scheduled-picker]')");
    await scheduledWait(window, "[...document.querySelectorAll('[data-scheduled-picker] img')].every(image => image.complete && image.naturalWidth > 0)");
    if (kind === "weekday") {
      await scheduledClick(window, test(`scheduled-weekday-option-${value}`));
    } else {
      if (kind === "month") await scheduledClick(window, test(`scheduled-month-option-${value}`));
      else {
        let time = value;
        if (kind === "once") {
          const normalized = value.replaceAll("/", "-").replace(" ", "T");
          const [date, clock] = normalized.split("T");
          time = clock;
          const targetMonth = date.slice(0, 7);
          for (let attempt = 0; attempt < 24; attempt++) {
            const current = await window.webContents.executeJavaScript("document.querySelector('[data-scheduled-picker]').dataset.visibleMonth");
            if (current === targetMonth) break;
            await scheduledClick(window, test(`scheduled-picker-${current > targetMonth ? "previous" : "next"}`));
          }
          await scheduledClick(window, test(`scheduled-date-option-${date}`));
        }
        await scheduledField(window, test("scheduled-picker-time-input"), time);
      }
      await scheduledClick(window, test("scheduled-picker-apply"));
    }
    await scheduledWait(window, "!document.querySelector('[data-scheduled-picker]')");
    return;
  }
  await window.webContents.executeJavaScript(
    `(()=>{const e=document.querySelector(${JSON.stringify(selector)}),p=e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:e.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(p,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event(e.tagName==='SELECT'?'change':'input',{bubbles:true}))})()`,
  );
  await new Promise((done) => setTimeout(done, 50));
}

export async function scheduledReload(window: BrowserWindow): Promise<void> {
  const loaded = new Promise<void>((done) =>
    window.webContents.once("did-finish-load", done),
  );
  window.webContents.reload();
  await loaded;
}

// Use Electron input and a DOM-derived hit target, not a fixed screen position
// or a synthetic click on an invisible control.
export async function click(window: BrowserWindow, selector: string): Promise<void> {
  const query = element(selector);
  await scheduledWait(window, `${query}?.checkVisibility() && !${query}.matches(':disabled,[aria-disabled=true]')`);
  const point = await window.webContents.executeJavaScript(`(() => {
    const target = ${query};
    target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    const bounds = target.getBoundingClientRect();
    const x = Math.round(bounds.left + bounds.width / 2);
    const y = Math.round(bounds.top + bounds.height / 2);
    return target.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
  })()`);
  assert.ok(point, `Scheduled control is not reachable: ${selector}`);
  window.webContents.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...point });
  window.webContents.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...point });
}

export function key(window: BrowserWindow, keyCode: string): void {
  window.webContents.sendInputEvent({ type: "keyDown", keyCode });
  window.webContents.sendInputEvent({ type: "keyUp", keyCode });
}

export async function shown(window: BrowserWindow, selector: string): Promise<void> {
  await scheduledWait(window, `${element(selector)}?.checkVisibility()`);
}

export async function gone(window: BrowserWindow, selector: string): Promise<void> {
  await scheduledWait(window, `!${element(selector)}`);
}

export async function textIncludes(window: BrowserWindow, selector: string, text: string): Promise<void> {
  await scheduledWait(window, `${element(selector)}?.checkVisibility() && ${element(selector)}.textContent.includes(${JSON.stringify(text)})`);
}
