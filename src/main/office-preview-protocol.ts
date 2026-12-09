import { app, net, protocol } from "electron";
import { resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { OFFICE_PREVIEW_ORIGIN } from "../shared/office-preview-address.js";

const scheme = new URL(OFFICE_PREVIEW_ORIGIN).protocol.slice(0, -1);
const rendererDirectory = new URL("../renderer/", import.meta.url);

export function registerOfficePreviewProtocol() {
  protocol.registerSchemesAsPrivileged([
    {
      scheme,
      privileges: { standard: true, secure: true, supportFetchAPI: true },
    },
  ]);
  void app.whenReady().then(() => {
    const development = app.isPackaged
      ? undefined
      : process.env.ELECTRON_RENDERER_URL;
    const viteDependencies = `/@fs${pathToFileURL(resolve("node_modules") + sep).pathname}`;
    protocol.handle(scheme, async (request) => {
      const url = new URL(request.url);
      if (url.host !== "preview" || request.method !== "GET")
        return new Response(null, { status: 404 });
      const path = url.pathname.slice(1);
      const packaged =
        path === "office-preview.html" ||
        /^(assets|office-assets)\/[\w./-]+$/.test(path);
      // The development renderer additionally needs Vite's runtime and browser dependencies.
      const developmentAsset =
        path === "@vite/client" ||
        path === "@react-refresh" ||
        path === "files/office-preview-entry.tsx" ||
        /^(node_modules|@id)\/[\w@./-]+$/.test(path) ||
        (url.pathname.startsWith(viteDependencies) &&
          /^[\w@./-]+$/.test(url.pathname.slice(viteDependencies.length)));
      if (!packaged && !(development && developmentAsset))
        return new Response(null, { status: 404 });
      if (path.split("/").some((part) => part === ".." || part === "."))
        return new Response(null, { status: 404 });
      const source = development
        ? new URL(url.pathname + url.search, development)
        : new URL(path, rendererDirectory);
      if (development && source.origin !== new URL(development).origin)
        return new Response(null, { status: 404 });
      try {
        return await net.fetch(source.href, { redirect: "error" });
      } catch {
        return new Response(null, { status: 404 });
      }
    });
  });
}
