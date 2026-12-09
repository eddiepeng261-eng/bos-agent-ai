export const OMP_HELPER_RESOURCE_PATHS: readonly string[];

export function prepareOmpRuntime(options?: {
  projectRoot?: string;
  runtimeRoot?: string;
  outputDirectory?: string;
  platform?: string;
  arch?: string;
  fetchArchive?: typeof fetch;
}): Promise<{
  target: string;
  outputDirectory: string;
  runtimePackageCount: number;
  copiedPaths: string[];
}>;
