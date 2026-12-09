export interface OmpScheduledToolHooks {
  issue(
    sessionId: string,
    generation: string,
    profile: string,
    fullAccess?: boolean,
    scope?: { cwd: string; writeRoots: string[] },
  ): { url: string; token: string } | null;
  observeApproval(
    sessionId: string,
    generation: string,
    event: {
      requestId: string;
      toolCallId: string;
      toolName: string;
      params: unknown;
      nativeSubagentId?: string;
    },
  ): Promise<void>;
  resolveApproval(
    sessionId: string,
    generation: string,
    requestId: string,
    approved: boolean,
  ): Promise<void>;
  revoke(sessionId: string, generation?: string): void;
}
