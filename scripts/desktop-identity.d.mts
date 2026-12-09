export interface DesktopIdentity {
  region: "global";
  environment: "local";
  productName: string;
  packageName: string;
  dataDirectoryName: string;
  windowsAppId: string;
  macArtifactPrefix: string;
  windowsArtifactPrefix: string;
}
export function desktopPackageIdentity(metadata: unknown): DesktopIdentity;
