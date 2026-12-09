export function platformKey(platform: string, arch: string): string;

export function downloadFile(url: string, destination: string, options?: {
  timeoutMs?: number;
  retryDelayMs?: number;
}): Promise<void>;

export function ensureBun(options?: {
  platform?: string;
  arch?: string;
  key?: string;
  runtimeRoot?: string;
}): Promise<boolean>;
