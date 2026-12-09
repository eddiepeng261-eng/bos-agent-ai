import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

const require = createRequire(import.meta.url);
// electron-builder already locks tar; use its extractor without running any
// downloaded package lifecycle scripts or modifying the host node_modules.
const { x: extract, t: list } = require("tar");

export async function prepareLockedNativePackage({ name, lock, directory, cacheDirectory, fetchArchive = fetch }) {
  if (!/^sha512-[A-Za-z0-9+/]+={0,2}$/.test(lock.integrity ?? "")) throw new Error(`native package has no locked SHA-512 integrity: ${name}`);
  const url = new URL(lock.resolved);
  if (url.protocol !== "https:") throw new Error(`native package archive must use HTTPS: ${name}`);
  const expected = Buffer.from(lock.integrity.slice(7), "base64");
  const cache = join(cacheDirectory, `${expected.toString("hex")}.tgz`);
  let bytes = await readFile(cache).catch(() => null);
  const valid = data => data && createHash("sha512").update(data).digest().equals(expected);
  if (!valid(bytes)) {
    console.log(`Downloading locked target-native package ${name}@${lock.version}`);
    const response = await fetchArchive(url.href, { signal: AbortSignal.timeout(180_000) });
    if (!response.ok) throw new Error(`native package download failed: ${name} (${response.status})`);
    bytes = Buffer.from(await response.arrayBuffer());
    if (!valid(bytes)) throw new Error(`native package SHA-512 integrity mismatch: ${name}`);
    await mkdir(cacheDirectory, { recursive: true });
    const temporary = `${cache}.${process.pid}.tmp`;
    await writeFile(temporary, bytes);
    await rename(temporary, cache);
  }
  let unsafeEntry;
  await list({ file: cache, strict: true, onReadEntry: entry => {
    if (!(entry.path === "package/" || entry.path.startsWith("package/")) ||
      entry.path.split("/").includes("..") || !["File", "Directory"].includes(entry.type)) unsafeEntry = entry.path;
  } });
  if (unsafeEntry) throw new Error(`unsafe native package archive entry: ${unsafeEntry}`);
  await mkdir(directory, { recursive: true });
  await extract({ file: cache, cwd: directory, strip: 1, strict: true });
  const pkg = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));
  if (pkg.name !== name || pkg.version !== lock.version) throw new Error(`native package metadata does not match yarn.lock: ${name}`);
  return directory;
}
