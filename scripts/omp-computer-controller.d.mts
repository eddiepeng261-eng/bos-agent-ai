interface ComputerController {
  capabilities(snapshot: unknown, signal?: AbortSignal): Promise<unknown>;
  run(code: string, timeout: number, snapshot: unknown, signal?: AbortSignal): Promise<unknown>;
  close(): Promise<void>;
}
export function restartableComputerController(
  create: () => ComputerController,
  invalidate: () => void,
): ComputerController & { reset(): Promise<void> };
export function sanitizeCapabilities(details: Record<string, unknown>): Record<string, unknown>;
export function desktopCapabilityReady(value: unknown): boolean;
