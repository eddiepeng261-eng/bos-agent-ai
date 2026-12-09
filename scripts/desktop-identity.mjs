/** Keep self-built installations separate from commercial desktop profiles. */
export function desktopPackageIdentity(metadata) {
  if (metadata?.name !== "bosagent-local" || metadata.productName !== "BosAgent Local") {
    throw new Error("Invalid local desktop package identity");
  }
  return {
    region: "global",
    environment: "local",
    packageName: metadata.name,
    productName: metadata.productName,
    dataDirectoryName: "BosAgent-Local",
    windowsAppId: "ai.bosagent.local",
    windowsArtifactPrefix: "BosAgent-Local",
    macArtifactPrefix: "BosAgent-Local",
  };
}
