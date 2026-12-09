import { join } from "node:path";
import {
  readOptionalText,
  writeAtomicFile,
} from "../../infrastructure/atomic-file.js";

const ENABLED_BLOCK = "generate_image:\n  enabled: true\n";

/** Turn on OMP `generate_image` without dropping other settings in the same file. */
export function withGenerateImageEnabled(source: string): string {
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  const text = source.replace(/\r\n/g, "\n");
  const lines = text.split("\n");
  const header = lines.findIndex((line) =>
    /^generate_image:\s*(?:#.*)?$/.test(line),
  );
  if (header < 0) {
    const base = text.length === 0 ? "" : text.endsWith("\n") ? text : `${text}\n`;
    const next = `${base}${ENABLED_BLOCK}`;
    return newline === "\n" ? next : next.replace(/\n/g, newline);
  }
  let enabledLine = -1;
  let sectionEnd = header + 1;
  for (let index = header + 1; index < lines.length; index++) {
    const line = lines[index] ?? "";
    if (line.trim() === "" || /^\s*#/.test(line)) {
      sectionEnd = index + 1;
      continue;
    }
    if (!/^\s/.test(line)) break;
    sectionEnd = index + 1;
    if (/^\s+enabled\s*:/.test(line)) {
      enabledLine = index;
      break;
    }
  }
  if (enabledLine >= 0) {
    if (/:\s*true\b/.test(lines[enabledLine] ?? "")) return source;
    lines[enabledLine] = (lines[enabledLine] ?? "").replace(/:.*/, ": true");
  } else {
    lines.splice(sectionEnd, 0, "  enabled: true");
  }
  let next = lines.join("\n");
  if (text.endsWith("\n") && !next.endsWith("\n")) next += "\n";
  return newline === "\n" ? next : next.replace(/\n/g, newline);
}

export function ensureGenerateImageEnabled(configDirectory: string): void {
  const path = join(configDirectory, "config.yml");
  const current = readOptionalText(path) ?? "";
  const next = withGenerateImageEnabled(current);
  if (next !== current) writeAtomicFile(path, next);
}

const IMAGE_MODEL_SELECTOR =
  /^[A-Za-z0-9][A-Za-z0-9._:/-]*\/[A-Za-z0-9][A-Za-z0-9._:/-]*$/;

/** Point OMP's image role at one saved image model without dropping other settings. */
export function withImageModelRole(source: string, selector: string): string {
  if (!IMAGE_MODEL_SELECTOR.test(selector) || selector.includes('"')) {
    throw new Error("Image model selector is invalid");
  }
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  const text = source.replace(/\r\n/g, "\n");
  const lines = text.split("\n");
  const header = lines.findIndex((line) => /^modelRoles:\s*(?:#.*)?$/.test(line));
  const imageLine = `  image: "${selector}"`;
  if (header < 0) {
    const base = text.length === 0 ? "" : text.endsWith("\n") ? text : `${text}\n`;
    const next = `${base}modelRoles:\n${imageLine}\n`;
    return newline === "\n" ? next : next.replace(/\n/g, newline);
  }
  let existing = -1;
  let sectionEnd = header + 1;
  for (let index = header + 1; index < lines.length; index++) {
    const line = lines[index] ?? "";
    if (line.trim() === "" || /^\s*#/.test(line)) {
      sectionEnd = index + 1;
      continue;
    }
    if (!/^\s/.test(line)) break;
    sectionEnd = index + 1;
    if (/^\s+image\s*:/.test(line)) existing = index;
  }
  if (existing >= 0) lines[existing] = imageLine;
  else lines.splice(sectionEnd, 0, imageLine);
  let next = lines.join("\n");
  if (text.endsWith("\n") && !next.endsWith("\n")) next += "\n";
  return newline === "\n" ? next : next.replace(/\n/g, newline);
}

/** Drop a previously saved image role. An empty selection must not keep choosing. */
export function withoutImageModelRole(source: string): string {
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  const text = source.replace(/\r\n/g, "\n");
  const lines = text.split("\n");
  const header = lines.findIndex((line) => /^modelRoles:\s*(?:#.*)?$/.test(line));
  if (header < 0) return source;
  let sectionEnd = header + 1;
  const kept: string[] = [];
  for (let index = header + 1; index < lines.length; index++) {
    const line = lines[index] ?? "";
    if (line.trim() === "" || /^\s*#/.test(line)) {
      sectionEnd = index + 1;
      continue;
    }
    if (!/^\s/.test(line)) break;
    sectionEnd = index + 1;
    if (!/^\s+image\s*:/.test(line)) kept.push(line);
  }
  const nextLines = [
    ...lines.slice(0, header),
    ...(kept.length ? ["modelRoles:", ...kept] : []),
    ...lines.slice(sectionEnd),
  ];
  let next = nextLines.join("\n");
  if (text.endsWith("\n") && !next.endsWith("\n")) next += "\n";
  return newline === "\n" ? next : next.replace(/\n/g, newline);
}

export function ensureImageModelRole(configDirectory: string, selector: string): void {
  const path = join(configDirectory, "config.yml");
  const current = readOptionalText(path) ?? "";
  const next = withImageModelRole(current, selector);
  if (next !== current) writeAtomicFile(path, next);
}

export function clearImageModelRole(configDirectory: string): void {
  const path = join(configDirectory, "config.yml");
  const current = readOptionalText(path) ?? "";
  const next = withoutImageModelRole(current);
  if (next !== current) writeAtomicFile(path, next);
}
