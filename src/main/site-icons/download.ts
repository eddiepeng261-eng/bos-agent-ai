import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { websiteOrigin } from "../../shared/site-icons";
import { isPublicIpv4, isSmallRasterIcon } from "./security";

/** Direct same-origin, fixed path, no cookies/referrer/proxy/redirects. DNS is pinned to prevent rebinding. */
export async function downloadSiteIcon(
  origin: string,
  signal: AbortSignal,
  mayConnect: () => boolean = () => true,
  network: {
    resolve: (
      hostname: string,
    ) => Promise<{ address: string; family: number }[]>;
    request: typeof request;
  } = {
    resolve: (hostname) => lookup(hostname, { family: 4, all: true }),
    request,
  },
): Promise<Buffer | null> {
  if (websiteOrigin(origin) !== origin || signal.aborted) return null;
  const hostname = new URL(origin).hostname;
  const addresses = await network.resolve(hostname);
  if (
    signal.aborted ||
    !mayConnect() ||
    !addresses.length ||
    addresses.some((item) => !isPublicIpv4(item.address))
  )
    return null;
  const address = addresses[0]!.address;
  return new Promise((resolve) => {
    const req = network.request(
      `${origin}/favicon.ico`,
      {
        signal,
        agent: false,
        maxHeaderSize: 8192,
        headers: {
          Accept: "image/png,image/x-icon,image/vnd.microsoft.icon",
          "Accept-Encoding": "identity",
        },
        lookup: (_host, options, callback) =>
          options.all
            ? callback(null, [{ address, family: 4 }])
            : callback(null, address, 4),
      },
      (response) => {
        if (
          response.statusCode !== 200 ||
          (response.headers["content-encoding"] &&
            response.headers["content-encoding"] !== "identity") ||
          Number(response.headers["content-length"] ?? 0) > 128 * 1024
        ) {
          response.destroy();
          resolve(null);
          return;
        }
        const chunks: Buffer[] = [];
        let length = 0;
        response.on("data", (chunk: Buffer) => {
          length += chunk.length;
          if (length > 128 * 1024) {
            response.destroy();
            resolve(null);
          } else chunks.push(chunk);
        });
        response.on("end", () => {
          const bytes = Buffer.concat(chunks);
          resolve(isSmallRasterIcon(bytes) ? bytes : null);
        });
        response.on("error", () => resolve(null));
        response.on("aborted", () => resolve(null));
      },
    );
    req.on("error", () => resolve(null));
    req.end();
  });
}
