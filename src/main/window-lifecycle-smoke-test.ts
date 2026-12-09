import { app, BrowserWindow } from "electron";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function prepareWindowLifecycleSmoke(root: string): void {
  mkdirSync(join(root, "host"));
  writeFileSync(join(root, "host", "desktop.json"), JSON.stringify({
    version: 1,
    onboarding: { completed: true, step: "done" },
  }));
}

import { waitForValue } from "./smoke-harness.js";

const waitFor = async (
  check: () => boolean | Promise<boolean>,
  description: string,
): Promise<void> => {
  await waitForValue(check, description, { timeoutMs: 8_000, intervalMs: 40 });
};

/** Real Main/preload/React regression; no model, user data, or OS input is used. */
export async function runWindowLifecycleSmoke(main: BrowserWindow, dependencies: {
  shutdown(): Promise<void>;
  verifyFocus: boolean;
}): Promise<void> {
  try {
    const created = new Promise<BrowserWindow>((resolve) => app.once("browser-window-created", (_event, window) => resolve(window)));
    await main.webContents.executeJavaScript("window.bosagent.openDebugTraceWindow()");
    const debug = await created;
    await waitFor(() => debug.webContents.executeJavaScript("Boolean(document.querySelector('.debug-trace-panel'))"), "debug panel mounts");

    main.show();
    app.focus({ steal: true });
    debug.show();
    debug.focus();
    if (dependencies.verifyFocus) await waitFor(() => debug.isFocused(), "debugger initially focused");
    app.emit("activate");
    await waitFor(() => main.isVisible() && (!dependencies.verifyFocus || (main.isFocused() && !debug.isFocused())), "activation restores existing main");

    main.minimize();
    await waitFor(() => main.isMinimized(), "main minimized");
    debug.focus();
    if (dependencies.verifyFocus) await waitFor(() => debug.isFocused(), "debugger focused while main minimized");
    app.emit("activate");
    await waitFor(() => !main.isMinimized() && main.isVisible() && (!dependencies.verifyFocus || main.isFocused()), "activation restores minimized main");

    main.hide();
    debug.focus();
    if (dependencies.verifyFocus) await waitFor(() => debug.isFocused(), "debugger focused while main hidden");
    app.emit("activate");
    await waitFor(() => main.isVisible() && (!dependencies.verifyFocus || main.isFocused()), "activation shows hidden main");
    if (BrowserWindow.getAllWindows().length !== 2) throw new Error("Activation duplicated an existing main window");
    process.stdout.write(dependencies.verifyFocus
      ? "BOSAGENT_DEBUG_TRACE_FOCUS_OK existing minimized hidden main-window-focused\n"
      : "BOSAGENT_DEBUG_TRACE_VISIBILITY_OK existing minimized hidden focus-not-checked\n");

    if (process.platform === "darwin") {
      await waitFor(() => main.webContents.executeJavaScript("Boolean(document.querySelector('[data-testid=workspace-mode-chat]'))"), "workspace ready");
      await main.webContents.executeJavaScript("document.querySelector('[data-testid=workspace-mode-chat]').click()");
      await waitFor(() => main.webContents.executeJavaScript("Boolean(document.querySelector('[data-testid=chat-input]'))"), "chat composer ready");
      const draft = Array.from({ length: 30 }, (_, index) => `Retained draft line ${index}`).join("\n");
      await main.webContents.executeJavaScript(`(() => {
        const input = document.querySelector('[data-testid=chat-input]');
        input.focus();
        document.execCommand('insertText', false, ${JSON.stringify(draft)});
      })()`);
      await waitFor(() => main.webContents.executeJavaScript("document.querySelector('[data-testid=chat-input]').scrollHeight > 180"), "draft layout ready");
      const originalContents = main.webContents;
      const originalRoute = originalContents.getURL();
      const scrollTop: number = await originalContents.executeJavaScript(`(() => {
        const input = document.querySelector('[data-testid=chat-input]');
        input.scrollTop = 80;
        window.__retainedWindowDocument = true;
        return input.scrollTop;
      })()`);
      if (scrollTop <= 0) throw new Error("Draft scroll fixture is not scrollable");
      let reloads = 0;
      originalContents.on("did-start-loading", () => { reloads++; });
      async function closeAndRestore(expectedWindows: number) {
        main.close();
        if (main.isDestroyed()) throw new Error("Ordinary close destroyed the macOS main window");
        await waitFor(() => {
          if (main.isDestroyed()) throw new Error("Ordinary close destroyed the macOS main window");
          return !main.isVisible();
        }, "close hides main window");
        app.emit("activate");
        await waitFor(() => main.isVisible() && (!dependencies.verifyFocus || main.isFocused()), "activation restores the same main window");
        if (main.webContents !== originalContents || reloads || originalContents.getURL() !== originalRoute)
          throw new Error("Restoring main recreated or reloaded the renderer");
        const retained = await originalContents.executeJavaScript(`(() => {
          const input = document.querySelector('[data-testid=chat-input]');
          return window.__retainedWindowDocument === true && input?.innerText === ${JSON.stringify(draft)} && input.scrollTop === ${scrollTop};
        })()`);
        if (!retained) throw new Error("Restoring main lost the document, chat draft or scroll position");
        if (BrowserWindow.getAllWindows().length !== expectedWindows)
          throw new Error("Closing or restoring main changed the window count");
      }
      await closeAndRestore(2);
      if (debug.isDestroyed()) throw new Error("Closing main destroyed the independent debugger");
      await new Promise<void>((resolve) => { debug.once("closed", resolve); debug.close(); });
      await closeAndRestore(1);
      await closeAndRestore(1);
      process.stdout.write("BOSAGENT_MAIN_WINDOW_RETAINED_OK debugger-open sole-window repeated-close same-renderer draft-scroll-retained no-reload\n");
    }

    // A genuinely destroyed window still needs the recreation fallback.
    main.destroy();
    app.emit("activate");
    await waitFor(() => BrowserWindow.getAllWindows().some(window => window !== debug && !window.isDestroyed() && window.isVisible() && (!dependencies.verifyFocus || window.isFocused())), "destroyed main window is recreated");
    process.stdout.write("BOSAGENT_DEBUG_TRACE_ACTIVATE_OK destroyed-main-window-recreated\n");
    const restored = BrowserWindow.getAllWindows().find(window => window !== debug)!;
    await waitFor(() => restored.webContents.executeJavaScript("Boolean(document.querySelector('[data-testid=workspace-mode-chat]'))"), "recreated workspace ready");
    restored.hide();
    app.once("before-quit", () => {
      app.emit("activate");
      if (!restored.isDestroyed() && restored.isVisible())
        throw new Error("Activation showed a window during quit");
    });
    app.once("will-quit", () => {
      if (!restored.isDestroyed() || !debug.isDestroyed()) {
        process.stderr.write("BOSAGENT_DEBUG_TRACE_SMOKE_FAILED: quit retained a window\n");
        app.exit(1);
        return;
      }
      process.stdout.write("BOSAGENT_MAIN_WINDOW_QUIT_OK hidden-window-destroyed\nBOSAGENT_DEBUG_TRACE_SMOKE_OK\n");
    });
    setTimeout(() => {
      process.stderr.write("BOSAGENT_DEBUG_TRACE_SMOKE_FAILED: app.quit did not finish\n");
      app.exit(1);
    }, 8_000).unref();
    app.quit();
  } catch (error) {
    process.stderr.write(`BOSAGENT_DEBUG_TRACE_SMOKE_FAILED: ${error instanceof Error ? error.message : String(error)}\n`);
    await dependencies.shutdown().catch(() => undefined);
    app.exit(1);
  }
}
