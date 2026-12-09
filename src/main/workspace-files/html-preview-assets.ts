import { parse, type DefaultTreeAdapterTypes } from "parse5";
import { posix } from "node:path";
import {
  FILE_MEDIA_LIMIT,
  FILE_TEXT_LIMIT,
} from "../../shared/workspace-files.js";
import { isHtmlPreview } from "../../shared/html-preview.js";
import { decodeText, versionOf } from "./content.js";
import { FileOperationError, readBounded, validateRelative } from "./paths.js";

const types: Readonly<Record<string, string>> = {
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".svg": "image/svg+xml",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
  ".json": "application/json",
};
const MAX_ASSETS = 128;
const MAX_TOTAL = 24 * 1024 * 1024;
const ENTRY_TYPE = "text/html; charset=utf-8";

export type PreviewAsset = { bytes: Buffer; type: string };
type Reference = { url: string; from: string };

function referencedCss(css: string) {
  return [
    ...css.matchAll(
      /url\(\s*(?:"([^"]+)"|'([^']+)'|([^\s)]+))\s*\)|@import\s*["']([^"']+)["']/gi,
    ),
  ].map((match) => match[1] ?? match[2] ?? match[3] ?? match[4]);
}

function referencedScript(
  script: string,
  from: string,
  entry: string,
): Reference[] {
  // Static URLs only. The browser can request only the files added to this snapshot.
  const imports = script.matchAll(
    /(?:\bimport\s*\(\s*|\b(?:from|import)\s+)["'](\.{1,2}\/[^"']+)["']/g,
  );
  const requests = script.matchAll(/\bfetch\s*\(\s*["']([^"']+)["']/g);
  return [
    ...Array.from(imports, (match) => ({ url: match[1], from })),
    ...Array.from(requests, (match) => ({ url: match[1], from: entry })),
  ];
}

function referencedHtml(html: string, entry: string): string[] {
  const refs: string[] = [];
  const pending: DefaultTreeAdapterTypes.Node[] = [parse(html)];
  while (pending.length) {
    const node = pending.pop()!;
    if ("childNodes" in node) {
      for (const child of node.childNodes) pending.push(child);
    }
    if (!("attrs" in node)) continue;
    const attrs = new Map(node.attrs.map(({ name, value }) => [name, value]));
    const { tagName } = node;
    const add = (name: string) => {
      const value = attrs.get(name);
      if (value) refs.push(value);
    };
    if (
      [
        "script",
        "img",
        "picture",
        "source",
        "video",
        "audio",
        "track",
        "image",
      ].includes(tagName)
    )
      add("src");
    if (
      tagName === "image" ||
      (tagName === "link" &&
        /\b(?:stylesheet|icon|preload|modulepreload)\b/i.test(
          attrs.get("rel") ?? "",
        ))
    )
      add("href");
    if (tagName === "video") add("poster");
    const srcset = attrs.get("srcset");
    if (srcset && !/^\s*data:/i.test(srcset))
      refs.push(
        ...srcset.split(",").map((choice) => choice.trim().split(/\s+/, 1)[0]),
      );
    const style = attrs.get("style");
    if (style) refs.push(...referencedCss(style));
    if (tagName === "style" || tagName === "script") {
      for (const child of node.childNodes) {
        if ("value" in child)
          refs.push(
            ...(tagName === "style"
              ? referencedCss(child.value)
              : referencedScript(child.value, entry, entry).map(
                  ({ url }) => url,
                )),
          );
      }
    }
  }
  return refs;
}

function localAsset({ url, from }: Reference) {
  const value = url.trim();
  if (!value || /^(?:data:|#)/i.test(value)) return null;
  if (value.startsWith("/") || /[\\:]/.test(value))
    throw new Error("non-local asset");
  const path = decodeURIComponent(value.split(/[?#]/, 1)[0]);
  if (!path || path.startsWith("/") || path.includes("\\"))
    throw new Error("invalid asset path");
  const relative = posix.normalize(posix.join(posix.dirname(from), path));
  validateRelative(relative);
  if (relative.split("/").some((part) => part.startsWith(".")))
    throw new Error("hidden asset");
  return relative;
}

export async function stageHtmlPreview(root: string, path: string) {
  if (
    !isHtmlPreview(path) ||
    path.split("/").some((part) => part.startsWith(".") && part !== ".tmp")
  )
    throw new FileOperationError("invalid", "fileWorkbench.errors.invalidPath");
  const { bytes, stamp } = await readBounded(root, path, FILE_TEXT_LIMIT);
  const { text } = decodeText(bytes);
  const entry = posix.basename(path);
  const directory = posix.dirname(path);
  const files = new Map<string, PreviewAsset>([
    [entry, { bytes, type: ENTRY_TYPE }],
  ]);
  const queued = referencedHtml(text, entry).map((url) => ({
    url,
    from: entry,
  }));
  const visited = new Set([entry]);
  let size = bytes.length;
  let limited = false;
  for (let index = 0; index < queued.length && index < 4096; index++) {
    const reference = queued[index];
    try {
      const relative = localAsset(reference);
      if (!relative || visited.has(relative)) continue;
      visited.add(relative);
      const extension = posix.extname(relative).toLowerCase();
      const type = types[extension];
      if (!type || files.size >= MAX_ASSETS || size >= MAX_TOTAL)
        throw new Error("asset outside preview limits");
      const { bytes: data } = await readBounded(
        root,
        posix.join(directory, relative),
        Math.min(FILE_MEDIA_LIMIT, MAX_TOTAL - size),
      );
      files.set(relative, { bytes: data, type });
      size += data.length;
      if (extension === ".css") {
        for (const url of referencedCss(data.toString("utf8")))
          queued.push({ url, from: relative });
      } else if (extension === ".js" || extension === ".mjs") {
        for (const ref of referencedScript(
          data.toString("utf8"),
          relative,
          entry,
        ))
          queued.push(ref);
      }
    } catch {
      limited = true;
    }
  }
  return {
    entry,
    files,
    size,
    limited: limited || queued.length > 4096,
    version: versionOf(bytes, stamp),
  };
}
