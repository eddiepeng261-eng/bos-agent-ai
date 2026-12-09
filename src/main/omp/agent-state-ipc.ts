import type { BrowserWindow, IpcMain } from "electron";
import type { AgentState } from "../../shared/agent.js";
import { agentDeliveryIdSchema } from "../../shared/agent-delivery.js";
import { IPC_CHANNELS } from "../../shared/channels.js";
import { AgentStateDelivery } from "./agent-state-delivery.js";

/** One in-flight snapshot for the entire business Renderer, including children. */
export function createAgentStateIpc(options: {
  window(): BrowserWindow | null;
  present(state: AgentState): AgentState;
  publication(state: AgentState): string | undefined;
  states(): Record<string, AgentState>;
}) {
  let ready = false;
  const delivery = new AgentStateDelivery((state, deliveryId) => {
    const window = options.window();
    if (!window || window.isDestroyed()) return;
    const presented = options.present(state);
    window.webContents.send(IPC_CHANNELS.event, {
      type: "agent",
      state: presented,
      deliveryId,
      publicationRef: options.publication(presented),
    });
  });
  const offer = (state: AgentState) => {
    if (ready) delivery.offer(state);
  };
  const suspend = () => {
    ready = false;
    delivery.reset();
  };
  return {
    offer,
    whenSent: (state: AgentState) =>
      ready ? delivery.whenSent(state) : Promise.resolve(),
    attach(window: BrowserWindow): void {
      suspend();
      // GUI work routinely focuses another app. Chromium occlusion throttling
      // must not suspend progress adoption, preload ACK timers or preview frames.
      window.webContents.setBackgroundThrottling(false);
      // Hash routes and child frames keep the same preload subscription.
      // Only replacing the main document requires a new ready handshake.
      window.webContents.on("did-start-navigation", (event) => {
        if (event.isMainFrame && !event.isSameDocument) suspend();
      });
      window.webContents.on("render-process-gone", suspend);
      window.once("closed", suspend);
    },
    register(ipc: Pick<IpcMain, "on">): void {
      const trusted = (event: Electron.IpcMainEvent) => {
        const window = options.window();
        return (
          window &&
          !window.isDestroyed() &&
          event.sender === window.webContents &&
          event.senderFrame === window.webContents.mainFrame
        );
      };
      ipc.on(IPC_CHANNELS.agentDeliveryReady, (event) => {
        if (!trusted(event)) return;
        // A StrictMode resubscription in the same frame does not grant another
        // in-flight credit. Navigation/crash already reset it in suspend().
        ready = true;
        for (const state of Object.values(options.states())) offer(state);
      });
      ipc.on(IPC_CHANNELS.agentDeliveryAck, (event, raw: unknown) => {
        if (!trusted(event)) return;
        const id = agentDeliveryIdSchema.safeParse(raw);
        if (id.success) delivery.acknowledge(id.data);
      });
    },
  };
}
