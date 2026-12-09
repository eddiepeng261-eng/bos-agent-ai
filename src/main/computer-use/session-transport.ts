import type { OmpSessionHost } from "../omp/session-host";

type Host = Pick<OmpSessionHost, "browserContext" | "computerCommand" | "isActive" | "stopSession">;

/** The browser shares the session host's transport, not its consent lifetime. */
export function computerSessionTransport(host: () => Promise<Host>) {
  return {
    nativeContext: async (command: Parameters<Host["browserContext"]>[0]) =>
      (await host()).browserContext(command),
    computerRpc: async (sessionId: string, command: Parameters<Host["computerCommand"]>[1]) =>
      (await host()).computerCommand(sessionId, command),
    stopComputer: async (sessionId: string) => {
      const current = await host();
      // User Stop removes the host before the asynchronous browser context
      // cleanup finishes. A failed acknowledgement must not revoke consent a
      // second time, nor restart a stop for an already retiring process.
      if (current.isActive(sessionId)) await current.stopSession(sessionId);
    },
  };
}
