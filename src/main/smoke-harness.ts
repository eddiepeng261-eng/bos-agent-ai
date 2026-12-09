import type { BrowserWindow } from "electron";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export interface WaitForDomOptions {
  timeoutMs?: number;
  intervalMs?: number;
  errorPrefix?: string;
  ignoreErrors?: boolean;
}

/** Poll a renderer-side JavaScript expression until it returns a truthy value. */
export async function waitForDom(
  window: BrowserWindow,
  expression: string,
  options: WaitForDomOptions = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const intervalMs = options.intervalMs ?? 50;
  const errorPrefix = options.errorPrefix ?? "Smoke condition timed out";
  const body = options.ignoreErrors
    ? `try { if (await (${expression})) return resolve(true); } catch {}`
    : `try { if (await (${expression})) return resolve(true); } catch (error) { return reject(error); }`;
  await window.webContents.executeJavaScript(
    `new Promise((resolve, reject) => {
      const deadline = Date.now() + ${timeoutMs};
      const check = async () => {
        ${body}
        if (Date.now() >= deadline) {
          return reject(new Error(${JSON.stringify(`${errorPrefix}: `)} + ${JSON.stringify(expression)}));
        }
        setTimeout(check, ${intervalMs});
      };
      void check();
    })`,
  );
}

/** Poll a main-process predicate until it returns a truthy value. */
export async function waitForValue<T>(
  read: () => T | Promise<T>,
  description: string,
  options: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<NonNullable<T>> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const intervalMs = options.intervalMs ?? 25;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value as NonNullable<T>;
    await delay(intervalMs);
  }
  throw new Error(`Timed out: ${description}`);
}

/** Reload the window and wait for the next did-finish-load event. */
export async function reloadWindow(window: BrowserWindow): Promise<void> {
  const loaded = new Promise<void>((resolve) =>
    window.webContents.once("did-finish-load", () => resolve()),
  );
  window.webContents.reload();
  await loaded;
}

/** Set a React controlled input/textarea/select value via its native setter and dispatch input/change. */
export async function setControlledField(
  window: BrowserWindow,
  elementExpression: string,
  value: string,
  missingMessage = "Controlled input element missing",
): Promise<void> {
  await window.webContents.executeJavaScript(
    `(() => {
      const input = ${elementExpression};
      if (!input) throw new Error(${JSON.stringify(missingMessage)});
      const prototype =
        input.tagName === "TEXTAREA"
          ? HTMLTextAreaElement.prototype
          : input.tagName === "SELECT"
            ? HTMLSelectElement.prototype
            : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, "value").set.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event(input.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
    })()`,
  );
}

/** Recursively verify that no file under root contains the plaintext secret sentinel. */
export async function assertNoPlaintext(
  root: string,
  sentinel: string,
  message = "Secret sentinel was persisted as plaintext",
): Promise<void> {
  const needle = Buffer.from(sentinel);
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const target = join(root, entry.name);
    if (entry.isDirectory()) {
      await assertNoPlaintext(target, sentinel, message);
    } else if (entry.isFile() && (await readFile(target)).includes(needle)) {
      throw new Error(message);
    }
  }
}
