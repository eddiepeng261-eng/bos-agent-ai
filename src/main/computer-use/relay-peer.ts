import WebSocket from "ws";
import { z } from "zod";
import { ComputerUseError } from "../../shared/computer-use";
import type { RelayConnection } from "../omp/browser-relay-process";
import { relayConnectionSchema } from "../omp/browser-relay-process";
import type { BrowserPageHost } from "./page-host";
const tabId = z.number().int().positive(),
  common = { t: z.literal("rpc"), id: z.number().int().nonnegative() };
const messageSchema = z.union([
  z.object({ t: z.literal("pong") }).strict(),
  z.discriminatedUnion("op", [
    // Native relay metadata for Chrome extension frames. Electron-owned pages
    // have no extension frames to clear; validate it without forwarding it.
    z.object({ ...common, op: z.literal("attach"), tabId, clearForeignFrames: z.boolean().optional() }).strict(),
    z.object({ ...common, op: z.literal("detach"), tabId }).strict(),
    z
      .object({
        ...common,
        op: z.literal("send"),
        tabId,
        sessionId: z.string().min(1).max(200).optional(),
        clearForeignFrames: z.boolean().optional(),
        method: z
          .string()
          .regex(/^[A-Za-z]+\.[A-Za-z0-9]+$/)
          .max(150),
        params: z.record(z.string(), z.unknown()).optional(),
      })
      .strict(),
    z
      .object({
        ...common,
        op: z.literal("createTab"),
        url: z.string().min(1).max(4096),
        active: z.boolean().optional(),
      })
      .strict(),
    z.object({ ...common, op: z.literal("removeTab"), tabId }).strict(),
    z.object({ ...common, op: z.literal("activateTab"), tabId }).strict(),
  ]),
]);
export class BrowserRelayPeer {
  private connections = new Map<
    string,
    {
      socket: WebSocket;
      connection: RelayConnection;
      controller: AbortController;
      unsubscribe: () => void;
    }
  >();
  constructor(
    private host: BrowserPageHost,
    private activate: (tabId: number) => void = () => {},
    private failed: (connectionId: string) => void = () => {},
  ) {}
  async connect(connection: RelayConnection): Promise<void> {
    relayConnectionSchema.parse(connection);
    this.host.authority.assert(connection.identity);
    if (this.connections.has(connection.identity.connectionId))
      throw new Error("Browser peer already connected");
    const socket = new WebSocket(
      connection.endpoint.replace("http:", "ws:") + "/ext",
      {
        headers: { Authorization: "Bearer " + connection.peerToken },
        maxPayload: 8 * 1024 * 1024,
        handshakeTimeout: 10_000,
      },
    );
    const controller = new AbortController();
    const failed = () => {
      if (controller.signal.aborted) return;
      controller.abort();
      unsubscribe();
      this.connections.delete(connection.identity.connectionId);
      try {
        this.host.authority.assert(connection.identity);
        this.host.detachAll(connection.identity.sessionId);
        this.failed(connection.identity.connectionId);
      } catch {}
      socket.terminate();
    };
    const send = (message: unknown) => {
      if (!controller.signal.aborted && socket.readyState === WebSocket.OPEN)
        socket.send(JSON.stringify(message));
    };
    const unsubscribe = this.host.subscribe((event) => {
      try {
        this.host.authority.assert(connection.identity);
        send(event);
      } catch {
        /* revoked connection never forwards new-run events */
      }
    });
    this.connections.set(connection.identity.connectionId, {
      socket,
      connection,
      controller,
      unsubscribe,
    });
    socket.on("message", (data) => {
      if (controller.signal.aborted) return;
      try {
        if (
          (Array.isArray(data)
            ? data.reduce((n, b) => n + b.length, 0)
            : data instanceof ArrayBuffer
              ? data.byteLength
              : data.length) >
          8 * 1024 * 1024
        )
          throw new Error("Browser frame limit");
        const frame = messageSchema.parse(JSON.parse(data.toString()));
        if (frame.t === "pong") return;
        this.host.authority.assert(connection.identity);
        void (async () => {
          try {
            const identity = connection.identity;
            let result: unknown;
            switch (frame.op) {
              case "attach":
                await this.host.attach(identity, frame.tabId);
                result = {};
                break;
              case "detach":
                await this.host.detach(identity, frame.tabId);
                result = {};
                break;
              case "send":
                result = await this.host.sendCdp(
                  identity,
                  frame.tabId,
                  frame.method,
                  frame.params,
                  frame.sessionId,
                  controller.signal,
                );
                break;
              case "createTab": {
                const tab = await this.host.createTarget(identity, frame.url, controller.signal);
                if (frame.active) this.activate(tab.tabId);
                result = { tab };
                break;
              }
              case "removeTab":
                await this.host.removeTarget(identity, frame.tabId);
                result = {};
                break;
              case "activateTab":
                this.host.authority.page(identity, frame.tabId);
                this.activate(frame.tabId);
                result = {};
                break;
            }
            this.host.authority.assert(identity);
            send({ t: "rpcResult", id: frame.id, ok: true, result });
          } catch (error) {
            send({
              t: "rpcResult",
              id: frame.id,
              ok: false,
              error:
                error instanceof ComputerUseError
                  ? error.message
                  : "Browser host request failed",
            });
          }
        })();
      } catch {
        failed();
      }
    });
    socket.on("close", failed);
    socket.on("error", failed);
    try {
      await new Promise<void>((done, reject) => {
        socket.once("open", done);
        socket.once("error", () =>
          reject(new Error("Browser peer connection failed")),
        );
        socket.once("close", () =>
          reject(new Error("Browser peer disconnected before ready")),
        );
      });
      this.host.authority.assert(connection.identity);
      send({
        t: "hello",
        userAgent: "Bosagent Electron",
        browserVersion: process.versions.chrome ?? "1",
        tabs: this.host.tabs(connection.identity),
        attachedTabIds: [],
        // Electron-owned pages are never Chrome-discarded. Advertise the
        // snapshot contract required by the pinned relay for safe discovery.
        discardedTabsProtocol: 1,
        instanceId: connection.identity.connectionId,
      });
    } catch (error) {
      await this.disconnect(connection.identity.connectionId);
      throw error;
    }
  }
  async disconnect(connectionId: string): Promise<void> {
    const owned = this.connections.get(connectionId);
    if (!owned) return;
    this.connections.delete(connectionId);
    owned.controller.abort();
    owned.unsubscribe();
    this.host.detachAll(owned.connection.identity.sessionId);
    owned.socket.terminate();
  }
  async dispose() {
    await Promise.all(
      [...this.connections.keys()].map((id) => this.disconnect(id)),
    );
  }
}
