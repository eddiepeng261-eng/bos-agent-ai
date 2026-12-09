import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  figmaCommandSchema,
  figmaToolParamsSchema,
  type FigmaCommand,
  type FigmaDesignResult,
  type FigmaResult,
  type FigmaSnapshot,
  type FigmaToolParams,
  type FigmaError,
} from "../../shared/figma.js";
import type { CredentialStore } from "../credential-store.js";
import {
  FigmaFault,
  parseFigmaLink,
  designContext,
  type DesignNode,
} from "./design.js";
import { figmaJson, figmaPng, type FigmaFetch } from "./http.js";

export const FIGMA_CREDENTIAL_KEY = "figma.rest.default";
const storedSchema = z
  .object({
    token: z.string().min(1),
    account: z.object({ id: z.string(), name: z.string() }).strict(),
    verifiedAt: z.string(),
  })
  .strict();
type Stored = z.infer<typeof storedSchema>;
export type FigmaObservation = {
  operationId: string;
  sessionId?: string;
  processGeneration?: string;
  action: "save" | "verify" | "disconnect" | "design";
  outcome: "succeeded" | "failed" | "cancelled";
  code?: FigmaError["code"];
};

/** Main owns all PATs. The runtime receives design content, never the credential. */
export class FigmaService {
  private revision = 0;
  private changing = false;
  private closed = false;
  private requests = new Map<string, AbortController>();
  private reads = 0;
  private fetcher: FigmaFetch;
  constructor(
    private options: {
      credentials: Pick<CredentialStore, "get" | "set" | "delete">;
      fetch?: FigmaFetch;
      observe?: (event: FigmaObservation) => void;
    },
  ) {
    this.fetcher = options.fetch ?? fetch;
  }

  private async stored(): Promise<Stored | null> {
    const raw = await this.options.credentials.get(FIGMA_CREDENTIAL_KEY);
    return raw ? storedSchema.parse(JSON.parse(raw)) : null;
  }
  async snapshot(): Promise<FigmaSnapshot> {
    const revision = this.revision,
      stored = await this.stored();
    if (revision !== this.revision) return this.snapshot();
    return {
      configured: !!stored,
      revision,
      account: stored?.account ?? null,
      verifiedAt: stored?.verifiedAt ?? null,
    };
  }
  private observe(event: FigmaObservation) {
    try {
      this.options.observe?.(event);
    } catch {
      /* Diagnostics cannot change a business result. */
    }
  }
  private fault(error: unknown, signal?: AbortSignal): FigmaFault {
    if (signal?.aborted)
      return new FigmaFault(
        signal.reason?.name === "TimeoutError" ? "timed_out" : "cancelled",
      );
    if (error instanceof FigmaFault) return error;
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      String(error.code).startsWith("secure_storage")
    )
      return new FigmaFault("secure_storage_failed");
    return new FigmaFault("network_failed");
  }
  async execute(
    raw: FigmaCommand,
    options?: { validated?: boolean },
  ): Promise<FigmaResult> {
    let command: FigmaCommand;
    if (options?.validated) {
      command = raw;
    } else {
      const parsed = figmaCommandSchema.safeParse(raw);
      if (!parsed.success) return new FigmaFault("conflict").result();
      command = parsed.data;
    }
    if (command.action === "cancel") {
      this.requests.get(command.requestId)?.abort();
      return this.current();
    }
    if (command.action === "read") return this.current();
    if (this.closed) return new FigmaFault("cancelled").result();
    if (this.changing) return new FigmaFault("busy").result();
    if (command.revision !== this.revision)
      return new FigmaFault("conflict").result();
    this.changing = true;
    const controller = new AbortController();
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(30_000),
    ]);
    const operationId =
      "requestId" in command ? command.requestId : randomUUID();
    this.requests.set(operationId, controller);
    try {
      if (command.action === "disconnect") {
        await this.options.credentials.delete(FIGMA_CREDENTIAL_KEY);
      } else {
        const token =
          command.action === "save"
            ? command.token
            : (await this.stored())?.token;
        if (!token) throw new FigmaFault("figma_not_configured");
        const user = await figmaJson(this.fetcher, "me", token, signal);
        const account = z
          .object({ id: z.string().min(1), handle: z.string().min(1) })
          .passthrough()
          .parse(user);
        signal.throwIfAborted();
        if (this.closed || command.revision !== this.revision)
          throw new FigmaFault("conflict");
        // Once the vault commit begins, report its actual result even if Cancel races it.
        await this.options.credentials.set(
          FIGMA_CREDENTIAL_KEY,
          JSON.stringify({
            token,
            account: { id: account.id, name: account.handle },
            verifiedAt: new Date().toISOString(),
          }),
        );
      }
      this.revision++;
      for (const [id, request] of this.requests)
        if (id !== operationId) request.abort();
      this.observe({
        operationId,
        action: command.action,
        outcome: "succeeded",
      });
      return await this.current();
    } catch (error) {
      const fault = this.fault(error, signal);
      this.observe({
        operationId,
        action: command.action,
        outcome: fault.code === "cancelled" ? "cancelled" : "failed",
        code: fault.code,
      });
      return fault.result();
    } finally {
      this.requests.delete(operationId);
      this.changing = false;
    }
  }
  private async current(): Promise<FigmaResult> {
    try {
      return { ok: true, snapshot: await this.snapshot() };
    } catch {
      return new FigmaFault("secure_storage_failed").result();
    }
  }
  async readDesign(
    raw: FigmaToolParams,
    external?: AbortSignal,
    scope: { sessionId?: string; processGeneration?: string } = {},
  ): Promise<FigmaDesignResult> {
    const operationId = randomUUID(),
      controller = new AbortController();
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(60_000),
      ...(external ? [external] : []),
    ]);
    if (this.closed) return new FigmaFault("cancelled").result();
    if (this.changing || this.reads >= 2)
      return new FigmaFault("busy").result();
    const revision = this.revision;
    this.requests.set(operationId, controller);
    this.reads++;
    try {
      const params = figmaToolParamsSchema.safeParse(raw);
      if (!params.success) throw new FigmaFault("invalid_link");
      const target = parseFigmaLink(params.data.url);
      if (
        target.nodeId &&
        params.data.nodeId &&
        target.nodeId !== params.data.nodeId
      )
        throw new FigmaFault("invalid_link");
      const nodeId = target.nodeId ?? params.data.nodeId;
      let stored: Stored | null;
      try {
        stored = await this.stored();
      } catch {
        throw new FigmaFault("secure_storage_failed");
      }
      if (!stored) throw new FigmaFault("figma_not_configured");
      const check = () => {
        signal.throwIfAborted();
        if (revision !== this.revision || this.closed)
          throw new FigmaFault("conflict");
      };
      const get = async (path: string) => {
        check();
        const value = await figmaJson(this.fetcher, path, stored.token, signal);
        check();
        return value;
      };
      const key = encodeURIComponent(target.fileKey);
      if (!nodeId) {
        const file = await get(`files/${key}?depth=2`);
        const directory = z
          .object({
            document: z.object({
              children: z
                .array(
                  z.object({
                    children: z
                      .array(
                        z.object({
                          id: z.string(),
                          name: z.string(),
                          type: z.string(),
                        }),
                      )
                      .optional(),
                  }),
                )
                .max(500),
            }),
          })
          .parse(file);
        const nodes = directory.document.children.flatMap(
          (page) => page.children ?? [],
        );
        if (nodes.length > 500) throw new FigmaFault("too_large");
        this.observe({
          ...scope,
          operationId,
          action: "design",
          outcome: "succeeded",
        });
        return { ok: true, kind: "nodes", fileKey: target.fileKey, nodes };
      }
      const data = z
        .object({
          version: z.string().min(1),
          nodes: z.record(
            z.string(),
            z
              .object({
                document: z.custom<DesignNode>(
                  (value) =>
                    !!value &&
                    typeof value === "object" &&
                    !Array.isArray(value),
                ),
                components: z.unknown().optional(),
                styles: z.unknown().optional(),
              })
              .nullable(),
          ),
        })
        .parse(
          await get(`files/${key}/nodes?ids=${encodeURIComponent(nodeId)}`),
        );
      const item = data.nodes?.[nodeId],
        root = item?.document;
      if (
        !root ||
        typeof root.id !== "string" ||
        typeof data.version !== "string" ||
        !data.version
      )
        throw new FigmaFault("not_found");
      const context = designContext(root, item.components, item.styles);
      const box = z
        .object({
          width: z.number().finite().nonnegative(),
          height: z.number().finite().nonnegative(),
        })
        .safeParse(root.absoluteBoundingBox);
      const edge = box.success
        ? Math.max(1, box.data.width, box.data.height)
        : 2048;
      const scale = Math.min(1, 2048 / edge);
      if (scale < 0.01) throw new FigmaFault("too_large");
      const image = await get(
        `images/${key}?ids=${encodeURIComponent(nodeId)}&format=png&scale=${scale}&version=${encodeURIComponent(data.version)}`,
      );
      const imageUrl = z
        .object({ images: z.record(z.string(), z.string().nullable()) })
        .parse(image).images[nodeId];
      if (typeof imageUrl !== "string") throw new FigmaFault("render_failed");
      const png = await figmaPng(this.fetcher, imageUrl, signal);
      check();
      this.observe({
        ...scope,
        operationId,
        action: "design",
        outcome: "succeeded",
      });
      return {
        ok: true,
        kind: "design",
        source: {
          url: `https://www.figma.com/design/${target.fileKey}?node-id=${nodeId.replace(":", "-")}`,
          nodeId,
          version: data.version,
          readAt: new Date().toISOString(),
        },
        context,
        image: { mimeType: "image/png", data: png },
      };
    } catch (error) {
      const fault = this.fault(error, signal);
      this.observe({
        operationId,
        action: "design",
        outcome: fault.code === "cancelled" ? "cancelled" : "failed",
        ...scope,
        code: fault.code,
      });
      return fault.result();
    } finally {
      this.requests.delete(operationId);
      this.reads--;
    }
  }
  close(): void {
    this.closed = true;
    this.revision++;
    for (const request of this.requests.values()) request.abort();
  }
}
