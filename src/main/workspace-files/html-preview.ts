import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { stageHtmlPreview } from "./html-preview-assets.js";
import { FileOperationError } from "./paths.js";

const HOST = "127.0.0.1";
const MAX_PREVIEWS_BYTES = 96 * 1024 * 1024;
const TTL = 30 * 60 * 1000;
const MAX_PREVIEWS = 32;
const LOCKDOWN =
  "default-src 'none'; base-uri 'none'; object-src 'none'; form-action 'none'";
type Preview = Awaited<ReturnType<typeof stageHtmlPreview>> & {
  authorize: () => Promise<string>;
  root: string;
  english: boolean;
  expires: ReturnType<typeof setTimeout>;
};

function send(
  response: ServerResponse,
  status: number,
  type: string,
  body: string | Buffer,
  csp = LOCKDOWN,
) {
  response.writeHead(status, {
    "Content-Type": type,
    "Content-Security-Policy": csp,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-DNS-Prefetch-Control": "off",
    "Access-Control-Allow-Origin": "*",
    "Permissions-Policy":
      "camera=(), microphone=(), geolocation=(), usb=(), serial=(), payment=(), display-capture=()",
  });
  response.end(body);
}

export class HtmlPreviewServer {
  private readonly active = new Map<string, Preview>();
  private readonly server = createServer(
    { requestTimeout: 10_000, headersTimeout: 5_000, maxHeaderSize: 8192 },
    (request, response) => {
      void this.serve(request, response).catch(() => {
        if (!response.headersSent)
          send(response, 404, "text/plain", "Preview unavailable");
        else response.destroy();
      });
    },
  );
  private ready?: Promise<number>;

  constructor() {
    this.server.maxConnections = 96;
  }
  private preparing = 0;

  private listen() {
    this.ready ??= new Promise<number>((resolve, reject) => {
      const failed = (error: Error) => {
        this.ready = undefined;
        reject(error);
      };
      this.server.once("error", failed);
      this.server.listen(0, HOST, () => {
        this.server.off("error", failed);
        this.server.unref();
        const address = this.server.address();
        if (address && typeof address !== "string") resolve(address.port);
        else reject(new Error("Preview server has no address"));
      });
    });
    return this.ready;
  }

  async prepare(
    path: string,
    authorize: () => Promise<string>,
    english: boolean,
  ) {
    if (
      this.preparing >= 2 ||
      this.active.size + this.preparing >= MAX_PREVIEWS
    )
      throw new FileOperationError(
        "limit",
        "fileWorkbench.errors.fileSizeLimit",
      );
    this.preparing++;
    try {
      const root = await realpath(await authorize());
      const snapshot = await stageHtmlPreview(root, path);
      const port = await this.listen();
      if ((await realpath(await authorize())) !== root)
        throw new FileOperationError(
          "denied",
          "fileWorkbench.errors.executionChanged",
        );
      const occupied = [...this.active.values()].reduce(
        (total, preview) => total + preview.size,
        0,
      );
      if (occupied + snapshot.size > MAX_PREVIEWS_BYTES)
        throw new FileOperationError(
          "limit",
          "fileWorkbench.errors.fileSizeLimit",
        );
      const id = randomUUID();
      const expires = setTimeout(() => this.release(id), TTL);
      expires.unref();
      this.active.set(id, { ...snapshot, root, authorize, english, expires });
      return {
        id,
        url: `http://${HOST}:${port}/${id}/`,
        version: snapshot.version,
        limited: snapshot.limited,
      };
    } finally {
      this.preparing--;
    }
  }

  release(id: string) {
    const preview = this.active.get(id);
    if (preview) clearTimeout(preview.expires);
    this.active.delete(id);
  }

  async close() {
    for (const id of this.active.keys()) this.release(id);
    if (this.ready) await this.ready.catch(() => undefined);
    if (this.server.listening) {
      await new Promise<void>((resolve) => {
        this.server.close(() => resolve());
        this.server.closeAllConnections();
      });
    }
    this.ready = undefined;
  }

  private async serve(request: IncomingMessage, response: ServerResponse) {
    const port = await this.ready;
    if (
      request.headers.host !== `${HOST}:${port}` ||
      !request.url?.startsWith("/")
    )
      return send(response, 404, "text/plain", "Preview unavailable");
    if (request.method !== "GET")
      return send(response, 405, "text/plain", "Method not allowed");
    const route = request.url
      .split("?", 1)[0]
      .match(/^\/([0-9a-f-]{36})\/(?:files\/(.+))?$/);
    const id = route?.[1];
    const preview = id ? this.active.get(id) : undefined;
    if (
      !id ||
      !preview ||
      (await realpath(await preview.authorize())) !== preview.root ||
      this.active.get(id) !== preview
    )
      return send(response, 404, "text/plain", "Preview unavailable");

    const origin = `http://${HOST}:${port}`;
    const prefix = `/${id}/files/`;
    if (!route?.[2]) {
      const src = prefix + encodeURIComponent(preview.entry);
      const notice = preview.english
        ? "Some resources could not be loaded. Preview uses local files."
        : "部分资源无法加载。预览仅使用本地文件。";
      const title = preview.english ? "HTML preview" : "HTML 预览";
      const fileTitle = preview.entry
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;");
      return send(
        response,
        200,
        "text/html; charset=utf-8",
        `<!doctype html>
        <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
        <title>${fileTitle}</title>
        <style>html,body{margin:0;height:100%}body{display:flex;flex-direction:column}
        p{margin:0;padding:.5rem;background:#fff3cd;color:#4d3900;font:14px system-ui}
        iframe{flex:1;min-height:0;width:100%;border:0}</style>
        ${preview.limited ? `<p role="status">${notice}</p>` : ""}
        <iframe src="${src}" title="${title}" sandbox="allow-scripts"></iframe>`,
        `${LOCKDOWN}; style-src 'unsafe-inline'; frame-src ${origin}${prefix}`,
      );
    }
    const parts = route[2].split("/").map((part) => decodeURIComponent(part));
    if (
      parts.some((part) => !part || part.includes("/") || part.includes("\\"))
    )
      return send(response, 404, "text/plain", "Preview unavailable");
    const asset = preview.files.get(parts.join("/"));
    if (!asset) return send(response, 404, "text/plain", "Preview unavailable");
    const allowed = origin + prefix;
    return send(
      response,
      200,
      asset.type,
      asset.bytes,
      [
        LOCKDOWN,
        "sandbox allow-scripts",
        `script-src 'unsafe-inline' ${allowed}`,
        `style-src 'unsafe-inline' ${allowed}`,
        `img-src data: blob: ${allowed}`,
        `font-src data: ${allowed}`,
        `media-src blob: ${allowed}`,
        `connect-src ${allowed}`,
      ].join("; "),
    );
  }
}
