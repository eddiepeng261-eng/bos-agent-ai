import { existsSync, statSync, realpathSync } from "node:fs";
import { isIP } from "node:net";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeniedReviewPath } from "../../shared/review";
import { ComputerUseError } from "../../shared/computer-use";
import type { ComputerAction } from "../../shared/computer-use";

const BLOCKED_PERMISSIONS = new Set([
  "media",
  "geolocation",
  "notifications",
  "camera",
  "microphone",
  "display-capture",
  "midi",
  "pointerLock",
  "idle-detection",
  "openExternal",
]);

const SENSITIVE_NAME =
  /提交|付款|支付|购买|删除|注销|转账|汇款|confirm purchase|buy now|delete account|pay now|submit payment/i;

const HTML_EXT = /\.(?:html?|xhtml)$/i;

export type ParsedBrowseUrl = {
  href: string;
  origin: string;
  protocol: "http:" | "https:" | "file:";
  hostname: string;
  port: string;
  localhost: boolean;
  filePath?: string;
};

export function normalizeBrowseInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new ComputerUseError("UNSUPPORTED_PROTOCOL", "网址无效。");
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) return trimmed;
  const looksLikeScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed);
  const looksLikeHostPort = /^[a-zA-Z0-9.-]+:\d/.test(trimmed);
  if (looksLikeScheme && !looksLikeHostPort) return trimmed;
  let hostname = "";
  try {
    hostname = new URL(`http://${trimmed}`).hostname.toLowerCase();
  } catch {
    // Let parseBrowseUrl return the normal invalid-URL error below.
  }
  const address = hostname.startsWith("[") ? hostname.slice(1, -1) : hostname;
  const ipVersion = isIP(address);
  const octets = ipVersion === 4 ? address.split(".").map(Number) : [];
  const privateIpv4 =
    ipVersion === 4 &&
    (octets[0] === 10 ||
      octets[0] === 127 ||
      (octets[0] === 169 && octets[1] === 254) ||
      (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
      (octets[0] === 192 && octets[1] === 168));
  const localHost =
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".lan") ||
    hostname.endsWith(".internal") ||
    address === "::1" ||
    address.startsWith("fc") ||
    address.startsWith("fd") ||
    address.startsWith("fe80:");
  return `${privateIpv4 || localHost ? "http" : "https"}://${trimmed}`;
}

export function parseBrowseUrl(raw: string): ParsedBrowseUrl {
  let parsed: URL;
  try {
    parsed = new URL(normalizeBrowseInput(raw));
  } catch {
    throw new ComputerUseError("UNSUPPORTED_PROTOCOL", "网址无效。");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ComputerUseError(
      "UNSUPPORTED_PROTOCOL",
      `不允许打开 ${parsed.protocol} 地址。`,
    );
  }
  const hostname = parsed.hostname.toLowerCase();
  const localhost =
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1" ||
    hostname === "[::1]";
  const port = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
  return {
    href: parsed.href,
    origin: parsed.origin,
    protocol: parsed.protocol,
    hostname,
    port,
    localhost,
  };
}

export function localhostResourceKey(url: ParsedBrowseUrl): string | null {
  if (!url.localhost) return null;
  return `localhost:${url.hostname}:${url.port}`;
}

/** Loaded page URL from WebContents (http(s) or a workspace file://). */
export function parsePageUrl(raw: string): ParsedBrowseUrl {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "about:blank" || trimmed.startsWith("about:")) {
    throw new ComputerUseError("UNSUPPORTED_PROTOCOL", "页面没有有效地址。");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ComputerUseError("UNSUPPORTED_PROTOCOL", "网址无效。");
  }
  if (parsed.protocol === "file:") {
    let filePath: string;
    try {
      filePath = fileURLToPath(parsed);
    } catch {
      throw new ComputerUseError("UNSUPPORTED_PROTOCOL", "本地文件地址无效。");
    }
    return fileTarget(filePath);
  }
  return parseBrowseUrl(trimmed);
}

/**
 * Agent / address-bar input: http(s) and localhost, or a workspace-relative
 * HTML file. Arbitrary file:// outside the preview root is refused.
 */
export function resolveBrowseTarget(
  raw: string,
  previewRoot: string | null,
): ParsedBrowseUrl {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new ComputerUseError("UNSUPPORTED_PROTOCOL", "网址无效。");
  }
  if (/^https?:\/\//i.test(trimmed)) return parseBrowseUrl(trimmed);
  if (isWorkspaceHtmlInput(trimmed)) {
    if (!previewRoot) {
      throw new ComputerUseError(
        "INVALID_REQUEST",
        "没有工作目录，无法预览本地 HTML。",
      );
    }
    return resolveWorkspaceHtml(trimmed, previewRoot);
  }
  return parseBrowseUrl(trimmed);
}

export function isWorkspaceFileTarget(url: ParsedBrowseUrl): boolean {
  return url.protocol === "file:" && !!url.filePath;
}

export function isPathInsideRoot(root: string, candidate: string): boolean {
  const resolvedRoot = resolve(root);
  const resolved = resolve(candidate);
  return resolved === resolvedRoot || resolved.startsWith(resolvedRoot + sep);
}

export function sameOrigin(left: string, right: string): boolean {
  try {
    return new URL(left).origin === new URL(right).origin;
  } catch {
    return false;
  }
}

export function isBlockedPagePermission(permission: string): boolean {
  return BLOCKED_PERMISSIONS.has(permission);
}

export function classifySensitiveAction(input: {
  action: ComputerAction;
  elementName?: string;
  elementRole?: string;
  url?: string;
}): { sensitive: boolean; reason: string } {
  if (input.action.type === "navigate") {
    try {
      const next = parseBrowseUrl(input.action.url);
      if (input.url && !sameOrigin(input.url, next.href))
        return { sensitive: true, reason: "导航到新的网站来源。" };
    } catch {
      return { sensitive: true, reason: "导航目标无法校验。" };
    }
  }
  const name = `${input.elementName ?? ""} ${input.elementRole ?? ""}`;
  if (SENSITIVE_NAME.test(name))
    return {
      sensitive: true,
      reason: "该操作可能提交表单、付款或删除数据。",
    };
  return { sensitive: false, reason: "" };
}

export function assertHttpUrl(raw: string): ParsedBrowseUrl {
  return parseBrowseUrl(raw);
}

export function isWorkspaceHtmlInput(raw: string): boolean {
  raw = raw.trim();
  if (/^https?:\/\//i.test(raw)) return false;
  if (/^file:/i.test(raw)) return true;
  if (HTML_EXT.test(raw.split(/[?#]/)[0] ?? "")) return true;
  return false;
}

function resolveWorkspaceHtml(
  raw: string,
  previewRoot: string,
  asset = false,
): ParsedBrowseUrl {
  const root = resolve(previewRoot);
  let candidate: string | null = null;
  if (/^file:/i.test(raw)) {
    try {
      candidate = fileURLToPath(raw);
    } catch {
      candidate = null;
    }
  } else if (isAbsolute(raw)) {
    candidate = raw;
  } else {
    const posix = raw.replaceAll("\\", "/").replace(/^\.\//, "");
    if (isDeniedReviewPath(posix)) {
      throw new ComputerUseError("ORIGIN_DENIED", "不能预览该路径。");
    }
    candidate = resolve(root, ...posix.split("/"));
  }
  if (!candidate) {
    throw new ComputerUseError("UNSUPPORTED_PROTOCOL", "本地文件地址无效。");
  }
  const absolute = resolve(candidate);
  if (!isPathInsideRoot(root, absolute)) {
    throw new ComputerUseError(
      "ORIGIN_DENIED",
      "只能预览当前工作目录内的 HTML 文件。",
    );
  }
  const relativePath = relative(root, absolute).replaceAll("\\", "/");
  if (!relativePath || isDeniedReviewPath(relativePath)) {
    throw new ComputerUseError("ORIGIN_DENIED", "不能预览该路径。");
  }
  if (!asset && !HTML_EXT.test(absolute)) {
    throw new ComputerUseError(
      "UNSUPPORTED_PROTOCOL",
      "本地预览只支持 HTML 文件。",
    );
  }
  if (!existsSync(absolute) || !statSync(absolute).isFile()) {
    throw new ComputerUseError(
      "NAVIGATION_FAILED",
      "工作目录里找不到该 HTML 文件。",
    );
  }
  const realRoot = realpathSync(root);
  const realFile = realpathSync(absolute);
  const realRelative = relative(realRoot, realFile).replaceAll("\\", "/");
  if (
    !isPathInsideRoot(realRoot, realFile) ||
    !realRelative ||
    isDeniedReviewPath(realRelative)
  ) {
    throw new ComputerUseError(
      "ORIGIN_DENIED",
      "不能预览工作目录之外或敏感目录内的文件。",
    );
  }
  return fileTarget(realFile);
}

function fileTarget(filePath: string): ParsedBrowseUrl {
  const absolute = resolve(filePath);
  const href = pathToFileURL(absolute).href;
  return {
    href,
    origin: pathToFileURL(absolute).origin || "file://",
    protocol: "file:",
    hostname: "",
    port: "",
    localhost: false,
    filePath: absolute,
  };
}

/** Subresources inherit the workspace boundary; address-bar and Agent navigation remain HTML-only. */
export function resolveBrowseResource(
  raw: string,
  previewRoot: string | null,
): ParsedBrowseUrl {
  if (raw.startsWith("file:")) {
    if (!previewRoot)
      throw new ComputerUseError("ORIGIN_DENIED", "没有已授权工作目录。");
    return resolveWorkspaceHtml(raw, previewRoot, true);
  }
  return parseBrowseUrl(raw);
}
