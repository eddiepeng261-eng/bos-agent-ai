export function appKey(name: unknown): string | null;

export type ComputerCatalogWindow = {
  id: string;
  app: string;
  appKey: string;
  title: string;
  pid?: number;
};

export type ComputerDecisionState = {
  enabled: boolean;
  acceptedPlatform?: boolean;
  observeAllowed: boolean;
  inputAllowed: boolean;
  foregroundAllowed: boolean;
  authorization: "unasked" | "allowed" | "disabled";
  authorized: boolean;
  windows: ComputerCatalogWindow[];
};

export type ComputerDecision =
  | {
      ok: true;
      effect: "discover" | "observe" | "input";
      appKey?: string;
      app?: string;
    }
  | {
      ok: false;
      message: string;
      appKey?: string;
      app?: string;
    };

export function decideComputerCall(
  params: unknown,
  state?: ComputerDecisionState | null,
): ComputerDecision;

export function setComputerContext(input: unknown): {
  enabled: boolean;
  phase: string;
  abortedInputs: number;
};

export function computerWorkerPolicy(): Record<string, unknown> | null;

export function preludeEnabled(): boolean;

export function normalizeWindowSelector(value: {
  id: number;
  app?: string;
  title?: string;
}): { id: string; app?: string; title?: string };
export function normalizeWindowSelector(
  value: unknown,
): string | symbol | { [key: string]: unknown };

export function coordinateSafeSnapshot(snapshot: unknown): unknown;

export function bindNativeComputerSession<T extends object>(
  native: T,
  policyForRun: () => Record<string, unknown> | null,
  platform?: NodeJS.Platform,
): T;

export function nativeComputerObservation(native: object, policy: Record<string, unknown> | null): {
  sessionId: unknown; runId: unknown; generation: unknown;
  windows: Array<{ id: string; app: string; title: string; pid?: number }>;
  targetId: string | null;
} | null;

export function bindController(
  value: { capabilities: (snapshot: unknown, signal?: AbortSignal) => Promise<unknown> } | null,
  create?: () => {
    capabilities(snapshot: unknown, signal?: AbortSignal): Promise<unknown>;
    run(code: string, timeout: number, snapshot: unknown, signal?: AbortSignal): Promise<unknown>;
    close(): Promise<void>;
  },
): unknown;
export function closeComputerSession(signal?: AbortSignal): Promise<unknown>;

export function assertComputerClipboard(): never;

export function assertApprovable(params: unknown): void;
export function invalidateComputerCapabilities(): void;
export function probeComputer(signal?: AbortSignal): Promise<{ available: boolean; reason?: string; capabilities?: unknown }>;

export function enter(
  session: { hasUI?: boolean },
  params: unknown,
  callContext?: {
    signal?: AbortSignal;
    toolCallId?: string;
    context?: {
      hasUI?: boolean;
      ui?: { select: (title: string, options: string[], metadata: unknown) => Promise<unknown> };
    };
  },
): Promise<{ signal: AbortSignal; finish: () => void }>;

export function note(params: unknown, result: unknown): void;

export function computerStatus(): {
  preview: { token: string; runId: string; generation: number; capturedAt: string; windowId: string | null } | null;
};

export function testingReset(): void;
