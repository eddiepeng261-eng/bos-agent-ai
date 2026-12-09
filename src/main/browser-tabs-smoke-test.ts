import type { BrowserWindow } from "electron";
import type { ComputerUseBrowserProjection } from "../shared/computer-use";
import type { BrowserService } from "./computer-use/service";

/** Exercise the top strip against real Main targets and native page hosts. */
export async function runBrowserTabsSmoke(
  window: BrowserWindow,
  service: BrowserService,
  sessionId: string,
  before: ComputerUseBrowserProjection,
) {
  const opened = await service.executeUi({ action: "createTarget", sessionId });
  if (opened.kind !== "snapshot" ||
    opened.snapshot.targets.length !== before.targets.length + 1 ||
    !opened.snapshot.activeTargetId ||
    opened.snapshot.activeTargetId === before.activeTargetId ||
    opened.snapshot.url !== "about:blank")
    throw Error("Creating a browser tab did not preserve and activate the new page");
  const selector = (id: string | null) => JSON.stringify(
    `.right-panel-tabs [data-browser-target="${id}"]`,
  );
  const created = selector(opened.snapshot.activeTargetId);
  const original = selector(before.activeTargetId);
  async function wait(expression: string) {
    await window.webContents.executeJavaScript(
      `new Promise((resolve,reject)=>{const end=Date.now()+5000;const check=()=>{if(${expression})return resolve(true);if(Date.now()>end)return reject(Error('Top browser tab timeout'));setTimeout(check,25)};check()})`,
    );
  }
  await wait(`document.querySelector(${created})?.getAttribute('aria-selected')==='true'`);
  const count = await window.webContents.executeJavaScript(
    `document.querySelectorAll('.right-panel-tabs [data-browser-target]').length`,
  );
  if (count !== opened.snapshot.targets.length)
    throw Error("Top strip does not show every Main browser target");
  await window.webContents.executeJavaScript(`document.querySelector(${original}).click()`);
  await wait(`document.querySelector(${original})?.getAttribute('aria-selected')==='true'`);
  const activated = await service.executeUi({ action: "snapshot", sessionId });
  if (activated.kind !== "snapshot" || activated.snapshot.activeTargetId !== before.activeTargetId)
    throw Error("Top tab selection did not activate the native browser target");
  await window.webContents.executeJavaScript(
    `document.querySelector(${created}).closest('.right-panel-tab-entry').querySelector('.right-panel-tab-close').click()`,
  );
  await wait(`!document.querySelector(${created})`);
  const restored = await service.executeUi({ action: "snapshot", sessionId });
  if (restored.kind !== "snapshot" ||
    restored.snapshot.targets.length !== before.targets.length ||
    restored.snapshot.activeTargetId !== before.activeTargetId)
    throw Error("Closing the top browser tab did not preserve the existing page");
  console.log("BOSAGENT_BROWSER_TOP_TABS_OK all-targets native-activation native-close");
}
