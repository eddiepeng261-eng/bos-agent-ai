export function prepareLockedNativePackage(options: {
  name: string;
  lock: { version: string; integrity: string; resolved: string };
  directory: string;
  cacheDirectory: string;
  fetchArchive?: typeof fetch;
}): Promise<string>;
