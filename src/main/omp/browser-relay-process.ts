import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import type { BrowserRunIdentity } from "../computer-use/identity";
import { browserRunIdentitySchema } from "../computer-use/identity";
import type { ResolvedOmpRuntimeResources } from "./runtime-resolver";
import {
  relayControlSchema,
  relayConnectionSchema,
  type RelayConnection,
} from "../../../scripts/omp-browser-transport.mjs";
export { relayControlSchema, relayConnectionSchema };
export type { RelayConnection };
const readySchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("ready"),
      port: z.number().int().min(1).max(65535),
    })
    .strict(),
  z
    .object({
      type: z.literal("error"),
      message: z.literal("Browser relay startup failed"),
    })
    .strict(),
]);
type OwnedChild = {
  child: ChildProcessWithoutNullStreams;
  exited: Promise<void>;
  didExit: boolean;
  stopping: boolean;
};

export class BrowserRelayProcess {
  private children = new Map<string, OwnedChild>();
  private disposed = false;
  constructor(
    private readonly runtime: ResolvedOmpRuntimeResources,
    private readonly options: {
      onUnexpectedExit?: (connectionId: string) => void;
    } = {},
  ) {}
  async start(
    identity: BrowserRunIdentity,
    signal?: AbortSignal,
  ): Promise<RelayConnection> {
    browserRunIdentitySchema.parse(identity);
    if (signal?.aborted) throw new Error("Browser relay startup cancelled");
    if (this.disposed || this.children.has(identity.connectionId))
      throw new Error("Browser relay connection is unavailable");
    const helper = join(
      this.runtime.runtimeDirectory,
      "scripts",
      "omp-browser-relay.ts",
    );
    if (!this.runtime.resourcePaths.includes(helper))
      throw new Error("Managed browser relay resource is missing");
    const child = spawn(this.runtime.bunPath, ["--no-env-file", helper], {
      cwd: this.runtime.runtimeDirectory,
      env: {
        ...Object.fromEntries(
          ["SystemRoot", "WINDIR", "TMPDIR", "TMP", "TEMP"].flatMap((key) =>
            process.env[key] ? [[key, process.env[key]]] : [],
          ),
        ),
        HOME: this.runtime.runtimeDirectory,
        PI_CODING_AGENT_DIR: this.runtime.runtimeDirectory,
      },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const owned: OwnedChild = {
      child,
      didExit: false,
      stopping: false,
      exited: Promise.resolve(),
    };
    owned.exited = new Promise((done) =>
      child.once("close", () => {
        owned.didExit = true;
        this.children.delete(identity.connectionId);
        done();
        if (!owned.stopping)
          this.options.onUnexpectedExit?.(identity.connectionId);
      }),
    );
    this.children.set(identity.connectionId, owned);
    const agentToken = randomBytes(32).toString("hex"),
      peerToken = randomBytes(32).toString("hex");
    child.stderr.resume(); // Never report private helper content as application diagnostics.
    try {
      const port = await new Promise<number>((done, reject) => {
        let pending = Buffer.alloc(0),
          completed = false;
        const finish = (error?: Error, port?: number) => {
          if (completed) return;
          completed = true;
          clearTimeout(timer);
          signal?.removeEventListener("abort", cancel);
          error ? reject(error) : done(port!);
        };
        const cancel = () =>
          finish(new Error("Browser relay startup cancelled"));
        signal?.addEventListener("abort", cancel, { once: true });
        const timer = setTimeout(
          () => finish(new Error("Browser relay handshake timed out")),
          10_000,
        );
        child.once("error", () =>
          finish(new Error("Browser relay process failed")),
        );
        child.once("exit", () =>
          finish(new Error("Browser relay exited before ready")),
        );
        child.stdin.on("error", () =>
          finish(new Error("Browser relay input failed")),
        );
        child.stdout.on("data", (chunk) => {
          pending = Buffer.concat([pending, Buffer.from(chunk)]);
          if (pending.length > 1024 * 1024) {
            void this.stop(identity.connectionId);
            finish(new Error("Browser relay frame limit exceeded"));
            return;
          }
          const newline = pending.indexOf(10);
          if (newline < 0) return;
          try {
            const result = readySchema.parse(
              JSON.parse(pending.subarray(0, newline).toString()),
            );
            pending = pending.subarray(newline + 1);
            if (completed || pending.length || result.type === "error")
              throw new Error();
            finish(undefined, result.port);
          } catch {
            void this.stop(identity.connectionId);
            finish(new Error("Invalid browser relay handshake"));
          }
        });
        if (signal?.aborted) {
          cancel();
          return;
        }
        child.stdin.write(
          JSON.stringify(
            relayControlSchema.parse({
              type: "initialize",
              identity,
              agentToken,
              peerToken,
            }),
          ) + "\n",
        );
      });
      if (this.disposed || owned.didExit || signal?.aborted)
        throw new Error("Browser relay startup cancelled");
      return relayConnectionSchema.parse({
        identity: { ...identity },
        endpoint: `http://127.0.0.1:${port}`,
        agentToken,
        peerToken,
      });
    } catch (error) {
      await this.stop(identity.connectionId);
      throw error;
    }
  }
  private async wait(
    owned: OwnedChild,
    milliseconds: number,
  ): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        owned.exited.then(() => true),
        new Promise<false>((done) => {
          timer = setTimeout(() => done(false), milliseconds);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  async stop(connectionId: string): Promise<void> {
    const owned = this.children.get(connectionId);
    if (!owned) return;
    owned.stopping = true;
    if (!owned.child.stdin.destroyed)
      owned.child.stdin.end(JSON.stringify({ type: "stop" }) + "\n");
    if (await this.wait(owned, 2000)) return;
    owned.child.kill("SIGTERM");
    if (await this.wait(owned, 1000)) return;
    owned.child.kill("SIGKILL");
    if (!(await this.wait(owned, 1000)))
      throw new Error("Browser relay exit is unconfirmed");
  }
  async closeParentInput(connectionId: string): Promise<void> {
    const owned = this.children.get(connectionId);
    if (!owned) return;
    owned.stopping = true;
    owned.child.stdin.end();
    if (!(await this.wait(owned, 2000))) await this.stop(connectionId);
  }
  async dispose(): Promise<void> {
    this.disposed = true;
    await Promise.all([...this.children.keys()].map((id) => this.stop(id)));
  }
}
