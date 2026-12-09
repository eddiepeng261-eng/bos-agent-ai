import type { BrowserPageHost } from "./computer-use/page-host";
import type { BrowserRunIdentity } from "./computer-use/identity";

/** Verify the actual views and unsent form data survive Main's run cleanup. */
export async function checkBrowserRunRetention(host: BrowserPageHost, identity: BrowserRunIdentity) {
  const ids = host.targets(identity.sessionId).map((target) => target.targetId);
  const contents = ids.map((id) => host.findTarget(identity.sessionId, id)!.view.webContents);
  for (const page of contents)
    await page.executeJavaScript("document.querySelector('#input').value = 'unsent'");
  await host.revokeAutomation(identity.sessionId, true);
  const remaining = host.targets(identity.sessionId);
  if (ids.some((id) => !remaining.some((target) => target.targetId === id)))
    throw Error("Browser pages changed or disappeared after run cleanup");
  for (const page of contents)
    if (page.isDestroyed() || await page.executeJavaScript("document.querySelector('#input').value") !== "unsent")
      throw Error("Browser page state was lost after run cleanup");
  console.log("BOSAGENT_BROWSER_RUN_PAGES_RETAINED_OK");
}
