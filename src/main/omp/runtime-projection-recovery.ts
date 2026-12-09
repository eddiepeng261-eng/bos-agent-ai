type RuntimeProjectionRecoveryOptions = {
  stopSession(sessionId: string): Promise<void>;
  clearApprovals(sessionId: string): void;
  interruptSubagents(sessionId: string): void;
  projectInterrupted(sessionId: string): void;
};

/** Stop projection after failure so SDK mirrors cannot outlive the PC view. */
export function createRuntimeProjectionRecovery(
  options: RuntimeProjectionRecoveryOptions,
): (sessionId: string) => Promise<boolean> {
  const pending = new Map<string, Promise<boolean>>();
  return async (sessionId) => {
    const existing = pending.get(sessionId);
    if (existing) return existing;
    const operation = (async () => {
      let stopped = false;
      try {
        await options.stopSession(sessionId);
        stopped = true;
      } catch {}
      options.clearApprovals(sessionId);
      if (stopped) options.interruptSubagents(sessionId);
      options.projectInterrupted(sessionId);
      return stopped;
    })();
    pending.set(sessionId, operation);
    try {
      return await operation;
    } finally {
      if (pending.get(sessionId) === operation) pending.delete(sessionId);
    }
  };
}
