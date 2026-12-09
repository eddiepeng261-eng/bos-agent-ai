import {
  SITE_ICON_CHANNEL,
  siteIconRequestSchema,
} from "../../shared/site-icons";
import {
  isTrustedOmpIpcSender,
  type OmpIpcMain,
  type OmpIpcWindow,
} from "../ipc";
import { activeProxyConfig, activeProxyRevision } from "../omp/proxy-config";
import { downloadSiteIcon } from "./download";

/** Memory-only bounded cache. No site history, full page URLs or network errors are logged. */
export function registerSiteIconIpc(deps: {
  ipcMain: OmpIpcMain;
  getWindow: () => OmpIpcWindow | undefined;
}): void {
  const cache = new Map<
    string,
    { expires: number; value: Promise<string | null> }
  >();
  let active = 0;
  deps.ipcMain.handle(SITE_ICON_CHANNEL, async (event, raw) => {
    if (!isTrustedOmpIpcSender(event, deps.getWindow()))
      throw new Error("Unauthorized IPC request");
    const origin = siteIconRequestSchema.parse(raw);
    const cached = cache.get(origin);
    if (cached && cached.expires > Date.now()) return cached.value;
    // Do not silently bypass configured application, shell, or system proxies.
    if (
      active >= 4 ||
      activeProxyConfig() ||
      [
        "HTTPS_PROXY",
        "https_proxy",
        "HTTP_PROXY",
        "http_proxy",
        "ALL_PROXY",
        "all_proxy",
      ].some((key) => process.env[key])
    )
      return null;
    const proxyRevision = activeProxyRevision();
    active++;
    const value = (async () => {
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const load = async () => {
          const { nativeImage, session } = await import("electron");
          if ((await session.defaultSession.resolveProxy(origin)) !== "DIRECT")
            return null;
          const bytes = await downloadSiteIcon(
            origin,
            controller.signal,
            () =>
              activeProxyRevision() === proxyRevision && !activeProxyConfig(),
          );
          if (!bytes) return null;
          const { resourceImagePreview } = await import(
            "../bos-sdk/resource-image-decoder"
          );
          const preview = await resourceImagePreview(bytes, "image/x-icon");
          if (preview.width > 512 || preview.height > 512) return null;
          const image = nativeImage.createFromBuffer(preview.thumbnail);
          const { width, height } = image.getSize();
          if (image.isEmpty() || width > 512 || height > 512) return null;
          return image.resize({ width: 32, height: 32 }).toDataURL();
        };
        return await Promise.race([
          load().finally(() => {
            active--;
          }),
          new Promise<null>((resolve) => {
            timer = setTimeout(() => {
              controller.abort();
              resolve(null);
            }, 4000);
          }),
        ]);
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    })();
    if (cache.size >= 256) cache.delete(cache.keys().next().value!);
    const entry = { expires: Date.now() + 3600000, value };
    cache.set(origin, entry);
    void value.then((result) => {
      if (!result) entry.expires = Date.now() + 300000;
    });
    return value;
  });
}
