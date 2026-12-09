import { spawn as nodeSpawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import type { Readable, Writable } from "node:stream";
import {
  availableModelSchema,
  type AvailableModel,
} from "../../shared/auth-types.js";
import { z } from "zod";
import { proxyRuntimeEnv } from "./proxy-config.js";
import {
  OAUTH_DOCUMENT_LIMIT,
  OAuthOperationError,
  oauthHelperCommandSchema,
  oauthHelperEventSchema,
  parseOAuthCredential,
  parseOAuthProvider,
  parseOAuthRevision,
  type OAuthCredential,
  type OAuthHelperCommand,
  type OAuthHelperEvent,
  type OmpOAuthProvider,
} from "./oauth-wire.js";

type Child = {
  stdin: Writable | null;
  stdout: Readable | null;
  stderr: Readable | null;
  once(event: string, listener: (...args: unknown[]) => void): unknown;
  kill(signal?: NodeJS.Signals): boolean;
};
type Options = {
  bunPath: string;
  helperPath: string;
  cwd: string;
  timeoutMs?: number;
  spawn?: (
    executable: string,
    args: string[],
    options: {
      cwd: string;
      env: NodeJS.ProcessEnv;
      stdio: ["pipe", "pipe", "pipe"];
      windowsHide: boolean;
    },
  ) => Child;
  commit(
    providerId: OmpOAuthProvider,
    revision: number,
    credential: OAuthCredential | null,
    attemptId?: string,
  ): Promise<number>;
};
type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};
type VisibleEvent = Extract<OAuthHelperEvent, { type: "auth" | "progress" }>;

/** Main owns lifecycle and persistence; tokens only travel through private stdio. */
export class OmpOAuthProcess {
  private child?: Child;
  private provider?: OmpOAuthProvider;
  private revision = 0;
  private attemptId?: string;
  private closed = false;
  private pending = new Map<string, Pending>();
  private listeners = new Set<(event: VisibleEvent) => void>();
  private failureListeners = new Set<() => void>();
  private persistence: Promise<void> = Promise.resolve();
  private exited: Promise<void> = Promise.resolve();
  private resolveExit?: () => void;
  constructor(private readonly options: Options) {}

  subscribe(listener: (event: VisibleEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  subscribeFailure(listener: () => void): () => void {
    this.failureListeners.add(listener);
    return () => this.failureListeners.delete(listener);
  }
  async start(
    providerId: string,
    credential: OAuthCredential | null,
    revision: number,
    signal?: AbortSignal,
  ): Promise<void> {
    if (
      this.child ||
      this.closed ||
      ![this.options.bunPath, this.options.helperPath, this.options.cwd].every(
        isAbsolute,
      )
    )
      throw new Error("OAuth 运行资源无效。");
    this.provider = parseOAuthProvider(providerId);
    this.revision = parseOAuthRevision(revision);
    const parsed =
      credential === null ? null : parseOAuthCredential(credential);
    const env: NodeJS.ProcessEnv = {};
    for (const key of ["TMPDIR", "TMP", "TEMP", "SystemRoot", "WINDIR", "PATH"])
      if (process.env[key] !== undefined) env[key] = process.env[key];
    Object.assign(env, {
      HOME: this.options.cwd,
      USERPROFILE: this.options.cwd,
      PI_CONFIG_DIR: ".",
      PI_CODING_AGENT_DIR: this.options.cwd,
      PI_O2_MANAGED_TOOLS: "1",
      XDG_CONFIG_HOME: this.options.cwd,
      XDG_CACHE_HOME: this.options.cwd,
      ...proxyRuntimeEnv(),
    });
    const abort = () => this.fail();
    try {
      if (signal?.aborted) throw new Error();
      this.child = (this.options.spawn ?? nodeSpawn)(
        this.options.bunPath,
        ["--no-env-file", this.options.helperPath],
        {
          cwd: this.options.cwd,
          env,
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
        },
      );
      this.exited = new Promise((resolve) => {
        this.resolveExit = resolve;
      });
      this.child.stdin?.on("error", () => this.fail());
      this.child.stdout?.on("error", () => this.fail());
      this.child.stderr?.on("error", () => this.fail());
      const decoder = new TextDecoder("utf-8", { fatal: true });
      let partial = "";
      this.child.stdout?.on("data", (chunk: Buffer) => {
        try {
          partial += decoder.decode(chunk, { stream: true });
          let newline: number;
          while ((newline = partial.indexOf("\n")) >= 0) {
            const line = partial.slice(0, newline);
            partial = partial.slice(newline + 1);
            if (Buffer.byteLength(line) > OAUTH_DOCUMENT_LIMIT)
              throw new Error();
            this.receive(JSON.parse(line));
          }
          if (Buffer.byteLength(partial) > OAUTH_DOCUMENT_LIMIT)
            throw new Error();
        } catch {
          this.fail();
        }
      });
      // Drain upstream diagnostics; never publish or persist their text.
      this.child.stderr?.on("data", () => undefined);
      this.child.once("error", () => {
        this.resolveExit?.();
        this.fail();
      });
      this.child.once("exit", () => {
        this.resolveExit?.();
        this.fail();
      });
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) this.fail();
      await this.request({
        type: "init",
        requestId: randomUUID(),
        providerId: this.provider,
        credential: parsed,
        revision: this.revision,
      });
    } catch {
      this.fail();
      await this.waitForExit();
      throw new Error("OAuth 授权进程启动失败。");
    } finally {
      signal?.removeEventListener("abort", abort);
    }
  }
  async login(
    method: "browser" | "device_code",
    attemptId: string,
  ): Promise<void> {
    if (
      method === "device_code" &&
      this.provider !== "openai-codex" &&
      this.provider !== "xai-oauth"
    )
      throw new Error("该供应商不支持设备码授权方式。");
    if (this.attemptId) throw new Error("已有 OAuth 授权正在进行。");
    this.attemptId = attemptId;
    try {
      await this.request(
        {
          type: "login",
          requestId: randomUUID(),
          providerId: this.requireProvider(),
          attemptId,
          method,
        },
        3 * 60_000,
      );
    } finally {
      if (this.attemptId === attemptId) this.attemptId = undefined;
    }
  }
  async cancel(attemptId: string): Promise<void> {
    if (this.attemptId !== attemptId) return;
    this.attemptId = undefined;
    // Termination also closes any native callback listener; late results cannot commit.
    this.fail();
    await this.waitForExit();
  }
  async broker(method: "GET" | "POST", path: string): Promise<unknown> {
    return this.request({
      type: "broker",
      requestId: randomUUID(),
      providerId: this.requireProvider(),
      method,
      path,
    });
  }
  async models(refresh = false): Promise<AvailableModel[]> {
    const result = await this.request({
      type: "models",
      requestId: randomUUID(),
      providerId: this.requireProvider(),
      refresh,
    });
    const parsed = z.array(availableModelSchema).max(500).safeParse(result);
    if (!parsed.success) throw new Error("OAuth 模型目录读取失败。");
    return parsed.data;
  }
  async refresh(expectedRevision: number): Promise<void> {
    if (expectedRevision !== this.revision)
      throw new Error("OAuth 凭据版本已变化。");
    const snapshot = (await this.broker("GET", "/v1/snapshot")) as {
      status?: number;
      body?: { credentials?: { id?: number; provider?: string }[] };
    };
    const entries = snapshot.body?.credentials;
    if (
      snapshot.status !== 200 ||
      !Array.isArray(entries) ||
      entries.length !== 1 ||
      entries[0].provider !== this.provider ||
      !Number.isSafeInteger(entries[0].id)
    )
      throw new Error("OAuth 授权续期失败。");
    const response = (await this.broker(
      "POST",
      `/v1/credential/${entries[0].id}/refresh`,
    )) as { status?: number };
    if (response.status !== 200) throw new Error("OAuth 授权续期失败。");
  }
  async flush(): Promise<void> {
    await this.request({
      type: "flush",
      requestId: randomUUID(),
      providerId: this.requireProvider(),
    });
    await this.persistence;
  }
  async close(): Promise<void> {
    if (!this.child) return;
    if (this.closed) {
      await this.waitForExit();
      return;
    }
    try {
      await this.request(
        {
          type: "close",
          requestId: randomUUID(),
          providerId: this.requireProvider(),
        },
        this.options.timeoutMs ?? 2000,
      );
    } catch {
      /* Bounded termination also covers a wedged native login. */
    } finally {
      this.fail();
      await this.waitForExit();
    }
  }
  private receive(raw: unknown): void {
    if (this.closed) return;
    const parsed = oauthHelperEventSchema.safeParse(raw);
    if (!parsed.success || parsed.data.providerId !== this.provider) {
      this.fail();
      return;
    }
    const event = parsed.data;
    if (event.type === "result") {
      const pending = this.pending.get(event.requestId);
      if (!pending) {
        this.fail();
        return;
      }
      this.pending.delete(event.requestId);
      clearTimeout(pending.timer);
      if (event.ok) pending.resolve(event.body);
      else pending.reject(event.failure ? new OAuthOperationError(event.failure) : new Error("OAuth 授权操作失败，请重试。"));
    } else if (event.type === "persist") {
      if (event.attemptId && event.attemptId !== this.attemptId) {
        this.fail();
        return;
      }
      this.persistence = this.persistence
        .then(async () => {
          if (this.closed || event.revision !== this.revision)
            throw new Error();
          const revision = await this.options.commit(
            event.providerId,
            event.revision,
            event.credential,
            event.attemptId,
          );
          if (this.closed || revision !== event.revision + 1) throw new Error();
          this.revision = revision;
          this.send({
            type: "commitAck",
            requestId: event.requestId,
            providerId: event.providerId,
            ok: true,
            revision,
          });
        })
        .catch(() => {
          if (!this.closed)
            this.send({
              type: "commitAck",
              requestId: event.requestId,
              providerId: event.providerId,
              ok: false,
            });
          this.fail(new OAuthOperationError({ phase: "vault_commit", reason: "unknown" }));
        });
    } else if (event.attemptId === this.attemptId) {
      for (const listener of this.listeners) listener(event);
    }
  }
  private request(
    command: OAuthHelperCommand,
    timeoutMs = this.options.timeoutMs ?? 30_000,
  ): Promise<unknown> {
    if (this.closed || !this.child)
      return Promise.reject(new Error("OAuth 授权进程已取消或退出。"));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.fail();
      }, timeoutMs);
      this.pending.set(command.requestId, { resolve, reject, timer });
      try {
        this.send(command);
      } catch {
        this.fail();
      }
    });
  }
  private send(command: OAuthHelperCommand): void {
    const parsed = oauthHelperCommandSchema.safeParse(command);
    if (!parsed.success || !this.child?.stdin?.writable)
      throw new Error("OAuth 内部请求无效。");
    this.child.stdin.write(JSON.stringify(parsed.data) + "\n", (error) => {
      if (error) this.fail();
    });
  }
  private requireProvider(): OmpOAuthProvider {
    if (!this.provider) throw new Error("OAuth 授权进程未启动。");
    return this.provider;
  }
  private fail(error = new Error("OAuth 授权已取消或执行失败。")): void {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    this.child?.kill("SIGKILL");
    for (const listener of this.failureListeners) listener();
    this.failureListeners.clear();
  }
  private async waitForExit(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.exited,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, 2000);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
