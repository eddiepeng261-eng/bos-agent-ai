import { randomBytes } from "node:crypto";
import {
  createServer,
  type Server,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { figmaToolParamsSchema } from "../../shared/figma.js";
import { FigmaFault } from "./design.js";
import type { FigmaService } from "./service.js";

type Capability = {
  sessionId: string;
  generation: string;
  requests: Set<AbortController>;
};
/** A process-scoped, read-only capability. No PAT crosses this localhost bridge. */
export class FigmaToolBridge {
  private server: Server | null = null;
  private url = "";
  private capabilities = new Map<string, Capability>();
  constructor(private service: FigmaService) {}
  async start(): Promise<void> {
    const server = createServer((request, response) => {
      void this.handle(request, response);
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Figma tool bridge unavailable");
    this.server = server;
    this.url = `http://127.0.0.1:${address.port}`;
    server.unref();
  }
  issue(
    sessionId: string,
    generation: string,
  ): { url: string; token: string } | null {
    this.revoke(sessionId);
    if (!this.server) return null;
    const token = randomBytes(32).toString("hex");
    this.capabilities.set(token, {
      sessionId,
      generation,
      requests: new Set(),
    });
    return { url: this.url, token };
  }
  revoke(sessionId: string, generation?: string): void {
    for (const [token, capability] of this.capabilities)
      if (
        capability.sessionId === sessionId &&
        (!generation || capability.generation === generation)
      ) {
        this.capabilities.delete(token);
        for (const request of capability.requests) request.abort();
      }
  }
  async close(): Promise<void> {
    for (const capability of this.capabilities.values())
      for (const request of capability.requests) request.abort();
    this.capabilities.clear();
    const server = this.server;
    this.server = null;
    if (server) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
  private async handle(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const controller = new AbortController();
    let capability: Capability | undefined;
    const finish = (status: number, value: unknown) => {
      if (!response.destroyed)
        response
          .writeHead(status, {
            "content-type": "application/json",
            "cache-control": "no-store",
          })
          .end(JSON.stringify(value));
    };
    response.on("close", () => controller.abort());
    try {
      const token = request.headers.authorization?.replace(/^Bearer /, "");
      capability = token ? this.capabilities.get(token) : undefined;
      if (
        !capability ||
        request.headers.origin ||
        request.method !== "POST" ||
        request.url !== "/read" ||
        request.headers.host !== new URL(this.url).host
      ) {
        finish(403, new FigmaFault("permission_denied").result());
        return;
      }
      if (capability.requests.size >= 2) {
        finish(429, new FigmaFault("busy").result());
        return;
      }
      capability.requests.add(controller);
      const chunks: Buffer[] = [];
      let size = 0;
      request.setTimeout(10_000, () => request.destroy());
      for await (const chunk of request) {
        size += chunk.length;
        if (size > 4096) {
          finish(413, new FigmaFault("invalid_link").result());
          return;
        }
        chunks.push(Buffer.from(chunk));
      }
      request.setTimeout(0);
      const params = figmaToolParamsSchema.safeParse(
        JSON.parse(Buffer.concat(chunks).toString("utf8")),
      );
      if (!params.success) {
        finish(400, new FigmaFault("invalid_link").result());
        return;
      }
      controller.signal.throwIfAborted();
      finish(
        200,
        await this.service.readDesign(params.data, controller.signal, {
          sessionId: capability.sessionId,
          processGeneration: capability.generation,
        }),
      );
    } catch {
      finish(
        400,
        new FigmaFault(
          controller.signal.aborted ? "cancelled" : "invalid_link",
        ).result(),
      );
    } finally {
      capability?.requests.delete(controller);
    }
  }
}
