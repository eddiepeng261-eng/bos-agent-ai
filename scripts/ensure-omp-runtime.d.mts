export function isRuntimePrepared(options?: {
  projectRoot?: string;
  outputDirectory?: string;
  platform?: string;
  arch?: string;
}): Promise<boolean>;

export function ensureOmpRuntime(options?: {
  projectRoot?: string;
  runtimeRoot?: string;
  outputDirectory?: string;
  platform?: string;
  arch?: string;
}): Promise<boolean>;
