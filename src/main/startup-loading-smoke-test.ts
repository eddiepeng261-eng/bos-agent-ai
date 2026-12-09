import type { BrowserWindow } from "electron";

/** Observe the very first document, before Renderer can paint a guessed route. */
export async function installStartupLoadingTrace(
  window: BrowserWindow,
): Promise<void> {
  await window.loadURL("about:blank");
  if (!window.webContents.debugger.isAttached())
    window.webContents.debugger.attach("1.3");
  await window.webContents.debugger.sendCommand("Page.enable");
  await window.webContents.debugger.sendCommand(
    "Page.addScriptToEvaluateOnNewDocument",
    {
      source: `(() => {
      const trace = window.__initialLoadingTrace = { hash: location.hash, firstSurface: null, sawWorkspaceSkeleton: false, sawStartupStatus: false };
      const sample = () => {
        const loading = document.querySelector('[data-testid="route-loading"]');
        trace.sawWorkspaceSkeleton ||= loading?.dataset.loadingPage === 'workspace';
        trace.sawStartupStatus ||= !!document.querySelector('[data-testid="startup-status"]');
        trace.firstSurface ??= document.querySelector('[data-testid="first-launch-welcome"]') ? 'welcome'
          : document.querySelector('[data-testid="connect-ai-page"]') ? 'ai'
          : loading ? loading.dataset.loadingPage + '-loading' : null;
      };
      const observer = new MutationObserver(sample);
      observer.observe(document, { childList: true, subtree: true, attributes: true });
      window.__stopInitialLoadingTrace = () => observer.disconnect();
    })()`,
    },
  );
}

export async function verifyInitialStartupEntry(
  window: BrowserWindow,
): Promise<void> {
  const trace = await window.webContents.executeJavaScript(
    `new Promise(resolve => {
    const deadline = Date.now() + 5000;
    const sample = () => {
      const trace = window.__initialLoadingTrace;
      if (trace?.firstSurface || Date.now() > deadline) return resolve(trace);
      setTimeout(sample, 20);
    };
    sample();
  })`,
    true,
  );
  if (
    trace?.hash !== "#/onboarding/welcome" ||
    trace.firstSurface !== "welcome" ||
    trace.sawWorkspaceSkeleton ||
    !trace.sawStartupStatus
  )
    throw new Error(
      `First application load did not start on startup: ${JSON.stringify(trace)}`,
    );
  process.stdout.write(
    "BOSAGENT_STARTUP_ENTRY_SMOKE_OK first=welcome workspace-skeleton=absent\n",
  );
  await window.webContents.executeJavaScript(
    "window.__stopInitialLoadingTrace?.(); delete window.__stopInitialLoadingTrace",
    true,
  );
  // Release this recorder's CDP session before the existing welcome regressions.
  window.webContents.debugger.detach();
}
