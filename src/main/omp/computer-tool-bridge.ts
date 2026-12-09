import { randomBytes } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import {
  CUA_LIMITS,
  cuaBridgeRequestSchema,
  cuaResultSchema,
  type CuaResult,
} from "../../shared/cua-computer";
import type { CuaDesktopService, DesktopCallContext } from "../computer-use/cua-desktop-service";
import { CUA_IN_FLIGHT_MESSAGE } from "../computer-use/cua-result";

type Capability = {
  sessionId: string;
  processGeneration: string;
  requests: Set<AbortController>;
};

/**
 * Loopback-only bridge between the OMP `computer` tool and Main. The bearer
 * token proves the calling process; Main still binds the real run identity.
 */
export class CuaToolBridge {
  private server: Server | null = null;
  private url = "";
  private capabilities = new Map<string, Capability>();

  constructor(
    private readonly service: CuaDesktopService,
    private readonly resolveContext: (
      sessionId: string,
      processGeneration: string,
      toolCallId: string,
    ) => DesktopCallContext | null,
  ) {}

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
    if (!address || typeof address === "string") throw new Error("Cua tool bridge unavailable");
    this.server = server;
    this.url = `http://127.0.0.1:${address.port}`;
    server.unref();
  }

  isRunning(): boolean {
    return this.server !== null;
  }

  issue(sessionId: string, processGeneration: string): { url: string; token: string } | null {
    this.revoke(sessionId);
    if (!this.server || !processGeneration) return null;
    const token = randomBytes(32).toString("hex");
    this.capabilities.set(token, { sessionId, processGeneration, requests: new Set() });
    return { url: this.url, token };
  }

  revoke(sessionId: string, processGeneration?: string): void {
    for (const [token, capability] of this.capabilities)
      if (
        capability.sessionId === sessionId &&
        (!processGeneration || capability.processGeneration === processGeneration)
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

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const controller = new AbortController();
    let capability: Capability | undefined;
    const finish = (status: number, value: CuaResult) => {
      if (response.destroyed) return;
      response
        .writeHead(status, { "content-type": "application/json", "cache-control": "no-store" })
        .end(JSON.stringify(value));
    };
    const reject = (code: BridgeFailureCode) => finish(200, failure(code));
    response.on("close", () => controller.abort());
    try {
      const token = request.headers.authorization?.replace(/^Bearer /, "");
      capability = token ? this.capabilities.get(token) : undefined;
      if (
        !capability ||
        request.headers.origin ||
        request.method !== "POST" ||
        request.url !== "/computer" ||
        request.headers.host !== new URL(this.url).host
      ) {
        finish(403, failure("UNAUTHORIZED"));
        return;
      }
      if (capability.requests.size >= 1) {
        reject("COMPUTER_BUSY");
        return;
      }
      capability.requests.add(controller);
      const chunks: Buffer[] = [];
      let size = 0;
      request.setTimeout(20_000, () => request.destroy());
      for await (const chunk of request) {
        size += chunk.length;
        if (size > CUA_LIMITS.requestBytes) {
          finish(413, failure("INVALID_REQUEST"));
          return;
        }
        chunks.push(Buffer.from(chunk));
      }
      request.setTimeout(0);
      const body = cuaBridgeRequestSchema.safeParse(
        JSON.parse(Buffer.concat(chunks).toString("utf8")),
      );
      if (!body.success) {
        finish(400, failure("INVALID_REQUEST"));
        return;
      }
      const context = this.resolveContext(
        capability.sessionId,
        capability.processGeneration,
        body.data.toolCallId,
      );
      // Stale credentials, an ended turn or a non-agent mode never reach the Driver.
      if (!context) {
        reject("UNAUTHORIZED");
        return;
      }
      if (controller.signal.aborted) {
        reject("CANCELLED");
        return;
      }
      const result = await this.service.execute(context, body.data.input, controller.signal);
      finish(200, cuaResultSchema.parse(result));
    } catch {
      finish(400, failure(controller.signal.aborted ? "CANCELLED" : "INVALID_REQUEST"));
    } finally {
      capability?.requests.delete(controller);
    }
  }
}

type BridgeFailureCode =
  | "UNAUTHORIZED"
  | "COMPUTER_BUSY"
  | "INVALID_REQUEST"
  | "CANCELLED"
  | "DRIVER_ERROR";

function failure(code: BridgeFailureCode): CuaResult {
  const message =
    code === "COMPUTER_BUSY"
      ? CUA_IN_FLIGHT_MESSAGE
      : code === "UNAUTHORIZED"
        ? "电脑控制尚未授权，请先在设置中开启 Computer Use。"
        : code === "CANCELLED"
          ? "电脑操作已取消。"
          : code === "INVALID_REQUEST"
            ? "电脑操作请求无效。"
            : "电脑执行端返回错误。";
  return {
    ok: false,
    error: { code, message, retryable: false, outcome: "not_executed" },
  };
}
