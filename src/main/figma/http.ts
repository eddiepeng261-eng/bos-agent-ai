import { FigmaFault } from "./design.js";

export type FigmaFetch = typeof fetch;
export async function responseBytes(
  response: Response,
  limit: number,
  signal: AbortSignal,
): Promise<Buffer> {
  if (Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel();
    throw new FigmaFault("too_large");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new FigmaFault("network_failed");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) throw new FigmaFault("too_large");
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}
export async function figmaJson(
  fetcher: FigmaFetch,
  path: string,
  token: string,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  const response = await fetcher(`https://api.figma.com/v1/${path}`, {
    headers: { "X-Figma-Token": token },
    signal,
    redirect: "error",
  });
  if (!response.ok) {
    const retry = response.headers.get("retry-after");
    await response.body?.cancel();
    if (response.status === 429)
      throw new FigmaFault(
        "rate_limited",
        retry && /^\d+$/.test(retry)
          ? Math.min(Number(retry), 2147483647)
          : undefined,
      );
    if ([401, 403].includes(response.status))
      throw new FigmaFault("permission_denied");
    if (response.status === 404) throw new FigmaFault("not_found");
    throw new FigmaFault("network_failed");
  }
  const bytes = await responseBytes(response, 10 * 1024 * 1024, signal);
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new FigmaFault("network_failed");
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new FigmaFault("network_failed");
  return value as Record<string, unknown>;
}
export async function figmaPng(
  fetcher: FigmaFetch,
  value: string,
  signal: AbortSignal,
): Promise<string> {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new FigmaFault("render_failed");
  }
  const hosts = [
    "s3-alpha.figma.com",
    "s3-alpha-sig.figma.com",
    "figma-alpha-api.s3.us-west-2.amazonaws.com",
    "figma-alpha-api.s3.amazonaws.com",
  ];
  const legacyBucket =
    ["s3-us-west-2.amazonaws.com", "s3.us-west-2.amazonaws.com"].includes(
      url.hostname,
    ) && url.pathname.startsWith("/figma-alpha-api/");
  if (
    url.protocol !== "https:" ||
    (!hosts.includes(url.hostname) && !legacyBucket) ||
    url.username ||
    url.password ||
    url.port
  )
    throw new FigmaFault("render_failed");
  // No API credential is forwarded to the image CDN or any redirect.
  const response = await fetcher(url, { signal, redirect: "error" });
  if (!response.ok) {
    await response.body?.cancel();
    throw new FigmaFault("render_failed");
  }
  const bytes = await responseBytes(response, 5 * 1024 * 1024, signal);
  if (
    bytes.length < 24 ||
    !bytes
      .subarray(0, 8)
      .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
    bytes.toString("ascii", 12, 16) !== "IHDR"
  )
    throw new FigmaFault("render_failed");
  const width = bytes.readUInt32BE(16),
    height = bytes.readUInt32BE(20);
  if (!width || !height || width * height > 32_000_000)
    throw new FigmaFault("too_large");
  return bytes.toString("base64");
}
