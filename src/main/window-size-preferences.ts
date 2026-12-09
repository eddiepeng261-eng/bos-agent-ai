import type { BrowserWindow } from "electron";
import { readOptionalText, writeAtomicFile } from "../infrastructure/atomic-file.js";

export type WindowSize = { width: number; height: number };

const MIN_WINDOW_SIZE: WindowSize = { width: 760, height: 560 };
const MAX_WINDOW_DIMENSION = 10_000;

export function readWindowSize(path: string): WindowSize | null {
  try {
    const raw = readOptionalText(path);
    if (raw === undefined) return null;
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object") return null;
    const { width, height } = value as Record<string, unknown>;
    if (typeof width !== "number" || typeof height !== "number" ||
        !Number.isInteger(width) || !Number.isInteger(height) ||
        width < MIN_WINDOW_SIZE.width || height < MIN_WINDOW_SIZE.height ||
        width > MAX_WINDOW_DIMENSION || height > MAX_WINDOW_DIMENSION) return null;
    return { width, height };
  } catch {
    return null;
  }
}

export function saveWindowSize(path: string, size: WindowSize): void {
  if (!Number.isInteger(size.width) || !Number.isInteger(size.height) ||
      size.width < MIN_WINDOW_SIZE.width || size.height < MIN_WINDOW_SIZE.height ||
      size.width > MAX_WINDOW_DIMENSION || size.height > MAX_WINDOW_DIMENSION) return;
  writeAtomicFile(path, JSON.stringify(size));
}

export function persistWindowSize(window: BrowserWindow, path: string): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    if (!window.isDestroyed()) {
      const [width, height] = window.getSize();
      try {
        saveWindowSize(path, { width, height });
      } catch {
        process.stderr.write("BOSAGENT_WINDOW_SIZE_SAVE_FAILED\n");
      }
    }
  };
  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, 250);
  };
  window.on("resize", schedule);
  window.on("close", flush);
  window.once("closed", () => {
    flush();
    window.removeListener("resize", schedule);
    window.removeListener("close", flush);
  });
  return flush;
}
