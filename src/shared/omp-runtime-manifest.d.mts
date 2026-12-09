export interface OmpRuntimeArtifact {
  path: string;
  sha256: string;
}

export interface OmpRuntimePackage {
  path: string;
  name: string;
  version: string;
  integrity: string;
}

export interface OmpRuntimeManifest {
  schemaVersion: 3;
  adaptations: Array<{ id: string; path: string; sourceSha256: string; resultSha256: string; before: string; after: string }>;
  omp: {
    packageName: string;
    version: string;
    packageIntegrity: string;
    sourceTag: string;
    sourceCommit: string;
    lockfile: string;
    lockfileSha256: string;
    packageDirectory: string;
    cliPath: string;
    minimumBunVersion: string;
    bunVersion: string;
    rpcProtocolVersion: 2;
  };
  platforms: Record<
    string,
    { bun: OmpRuntimeArtifact; resources: OmpRuntimeArtifact[]; runtimePackages: OmpRuntimePackage[];
      packageOverrides: Record<string, { lockfile: string; lockfileSha256: string; selector: string }> }
  >;
}

export function safeArtifactPath(root: string, artifactPath: string): string;
export function parseOmpRuntimeManifest(value: unknown): OmpRuntimeManifest;
