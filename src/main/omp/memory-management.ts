import { randomUUID, createHash } from "node:crypto";
import { readFile, realpath, lstat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { load } from "js-yaml";
import { z } from "zod";
import { writeAtomicFile } from "../../infrastructure/atomic-file";
import {
  memoryCommandSchema,
  memorySnapshotSchema,
  type MemoryCommand,
  type MemoryResult,
  type MemorySnapshot,
} from "../../shared/memory-management";
import type { GlobalMemoryHooks } from "../../shared/global-memory";
import type { BindingSnapshot } from "../../shared/bos-sdk";
import { pcMemoryIdentity } from "../bos-sdk/pc-binding-state";
import { GlobalMemoryBridge } from "./global-memory-bridge";
import { GlobalMemoryProcess } from "./global-memory-process";
import type { ScheduledProjectRef } from "../../shared/scheduled-model";
import { readWorkspaceIdentity } from "./workspace-identity";
import { projectMemoryDirectory, projectMemorySource } from "./project-memory-location";
import type { OmpDataPaths } from "./data-paths";
import type { OmpRuntimePaths } from "./process-contract";
import type { DesktopLogSink } from "../desktop-log";

const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const settingsSchema = z
  .object({ enabled: z.boolean(), revision: z.string() })
  .strict();
type Runner = Pick<GlobalMemoryProcess, "run" | "close">;
export type MemoryProjectResolver = (
  ref: ScheduledProjectRef,
) => Promise<{ cwd: string }>;

/** One Main owner for the application gate; native stores remain content owners. */
export class MemoryManagement implements GlobalMemoryHooks {
  private settings = { enabled: true, revision: "initial" };
  private failure = false;
  private changing = false;
  private queue: Promise<unknown> = Promise.resolve();
  private route = new AbortController();
  private readonly listeners = new Set<(sessions?: readonly string[]) => Promise<void>>();
  private readonly issued = new Map<
    string,
    { generation: string; policy: string; projectScope?: string; project?: { source: string; folderId: string } }
  >();
  constructor(
    private readonly paths: OmpDataPaths,
    private readonly process: Runner,
    private readonly bridge: GlobalMemoryBridge,
    private readonly identity: () => string | null,
    private readonly namespace: string,
    private readonly isBusy: () => boolean = () => false,
    private readonly log?: Pick<DesktopLogSink, "record">,
    private readonly namespaceRoot = join(homedir(), ".bosagent", "memory", namespace),
  ) {
    bridge.setPolicy(() => this.enabled());
  }
  async initialize() {
    try {
      this.settings = settingsSchema.parse(
        JSON.parse(
          await readFile(
            join(this.paths.hostRoot, "memory-settings.json"),
            "utf8",
          ),
        ),
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        this.failure = true;
    }
  }
  enabled() {
    return !this.failure && !this.changing && this.settings.enabled;
  }
  identityChanged() {
    this.route.abort();
    this.route = new AbortController();
    const identity = this.identity();
    const scope = identity && hash(this.namespace + identity);
    const sessions = [...this.issued].filter(([, entry]) =>
      entry.projectScope && entry.projectScope !== scope).map(([id]) => id);
    if (sessions.length) {
      void Promise.all([...this.listeners].map(listener => listener(sessions))).catch(() => {
        console.warn("BOSAGENT_PROJECT_MEMORY_REVOKE_FAILED");
      });
    }
  }
  unavailable() {
    this.failure = true;
  }
  onChange(listener: (sessions?: readonly string[]) => Promise<void>) {
    this.listeners.add(listener);
  }
  issue(session: string, generation: string, recallOnly?: boolean) {
    this.issued.set(session, {
      generation,
      policy: `${this.settings.revision}:${this.enabled()}`,
    });
    return this.bridge.issue(session, generation, recallOnly);
  }
  revoke(session: string, generation?: string) {
    if (!generation || this.issued.get(session)?.generation === generation)
      this.issued.delete(session);
    this.bridge.revoke(session, generation);
  }
  needsRestart(session: string, generation: string) {
    const issued = this.issued.get(session);
    const identity = this.identity();
    return (
      this.bridge.needsRestart(session, generation) ||
      (issued?.generation === generation &&
        (issued.policy !== `${this.settings.revision}:${this.enabled()}` ||
          (issued.projectScope !== undefined &&
            (!identity || issued.projectScope !== hash(this.namespace + identity)))))
    );
  }
  async projectSourceChanged(session: string, generation: string): Promise<boolean> {
    const issued = this.issued.get(session);
    if (issued?.generation !== generation || !issued.project) return false;
    const project = await projectMemorySource(issued.project.source).catch(() => undefined);
    return project?.folderId !== issued.project.folderId;
  }
  async prepareProjectMemory(cwd: string, session: string, generation: string) {
    const issued = this.issued.get(session);
    const identity = this.identity();
    if (!this.enabled() || !identity || issued?.generation !== generation) return;
    const route = this.route.signal;
    const scope = hash(this.namespace + identity);
    try {
      const project = await projectMemorySource(cwd);
      if (!project) return;
      const root = await projectMemoryDirectory(this.namespaceRoot, scope, project.folderId, true);
      if (route.aborted || this.identity() !== identity ||
          !this.enabled() || this.issued.get(session) !== issued) return;
      issued.projectScope = scope;
      issued.project = project;
      return { root, folderId: project.folderId };
    } catch {
      console.warn("BOSAGENT_PROJECT_MEMORY_UNAVAILABLE");
    }
  }
  private settingsSnapshot(): MemorySnapshot {
    if (this.failure) throw new Error("memory.readFailed");
    return { ...this.settings, backend: "application", entries: [] };
  }
  async execute(
    raw: MemoryCommand,
    resolveProject?: MemoryProjectResolver,
  ): Promise<MemoryResult> {
    const command = memoryCommandSchema.parse(raw);
    if (command.action === "settings")
      return { snapshot: this.settingsSnapshot() };
    const operationId = randomUUID();
    const operation = this.queue
      .catch(() => undefined)
      .then(async () => {
        const mutation = command.action !== "list";
        try {
          if (mutation && this.isBusy()) throw new Error("memory.busy");
          const result = await this.perform(command, resolveProject);
          if (mutation) {
            try {
              this.log?.record("memory.operation", {
                operationId,
                action: command.action,
                scope: "scope" in command ? command.scope : "application",
                outcome: "succeeded",
                count: result.snapshot.entries.length,
              });
            } catch {
              /* Diagnostics do not change the commit result. */
            }
          }
          return result;
        } catch (error) {
          try {
            this.log?.record(
              "memory.operation",
              { operationId, action: command.action, outcome: "failed" },
              "warn",
            );
          } catch {
            /* Preserve the original failure. */
          }
          throw error;
        }
      });
    this.queue = operation;
    return operation;
  }
  private async quiesce() {
    this.bridge.invalidate();
    await Promise.all([...this.listeners].map((listener) => listener()));
  }
  private async perform(
    command: Exclude<MemoryCommand, { action: "settings" }>,
    resolveProject?: MemoryProjectResolver,
  ): Promise<MemoryResult> {
    if (this.failure) throw new Error("memory.readFailed");
    if (command.action === "setEnabled") {
      if (command.revision !== this.settings.revision)
        throw new Error("memory.conflict");
      this.changing = true;
      try {
        await this.quiesce();
        const next = { enabled: command.enabled, revision: randomUUID() };
        writeAtomicFile(
          join(this.paths.hostRoot, "memory-settings.json"),
          JSON.stringify(next),
        );
        this.settings = next;
      } finally {
        this.changing = false;
      }
      return { snapshot: this.settingsSnapshot() };
    }
    const identity = this.identity();
    if (!identity || command.resource.identity !== identity)
      throw new Error("memory.identityChanged");
    const signal = this.route.signal;
    const current = () => !signal.aborted && this.identity() === identity;
    const scope = hash(this.namespace + identity);
    const run = async (value: unknown) => {
      try {
        return await this.process.run(scope, value, current, signal);
      } catch (error) {
        if (!current()) throw new Error("memory.identityChanged");
        throw error;
      }
    };
    let native: unknown;
    if (command.scope === "personal") {
      native = await run(
        command.action === "list"
          ? { operation: "snapshot" }
          : {
              operation: "change",
              revision: command.revision,
              change: command.change,
            },
      );
    } else {
      const ref = command.resource.projectRef;
      if (!ref || !resolveProject || !command.resource.project)
        throw new Error("memory.projectUnavailable");
      const resolved = await resolveProject(ref);
      const location = await projectMemorySource(resolved.cwd);
      const requested = await realpath(command.resource.project).catch(() => {
        throw new Error("memory.projectUnavailable");
      });
      if (!location || requested !== location.source)
        throw new Error("memory.projectUnavailable");
      const { source: project, identity: actual, folderId } = location;
      const configDirectory = await lstat(join(project, ".bosagent")).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
      if (configDirectory?.isSymbolicLink()) throw new Error("memory.projectUnavailable");
      await projectMemoryDirectory(this.namespaceRoot, scope, folderId);
      const backend = await this.backend(project, project);
      if (backend !== "mnemopi" && backend !== "off") {
        if (command.action === "change") throw new Error("memory.unsupported");
        return {
          snapshot: { revision: "", enabled: false, backend, entries: [] },
        };
      }
      const stillCurrent = async () => {
        const latest = await resolveProject(ref);
        return (
          current() &&
          (await realpath(latest.cwd).catch(() => "")) === project &&
          JSON.stringify(await readWorkspaceIdentity(project)) ===
            JSON.stringify(actual)
        );
      };
      const mutation = command.action === "change";
      this.changing = mutation;
      try {
        if (mutation) await this.quiesce();
        if (!(await stillCurrent())) throw new Error("memory.identityChanged");
        native = await run({
          operation: "project",
          source: project,
          folderId,
          identity: actual,
          ...(command.action === "list" && command.offset !== undefined ? { offset: command.offset } : {}),
          ...(command.action === "change"
            ? { revision: command.revision, change: command.change }
            : {}),
        });
        native = {
          ...memorySnapshotSchema.parse(native),
          enabled: backend !== "off",
          backend,
        };
        if (!(await stillCurrent())) throw new Error("memory.identityChanged");
      } finally {
        this.changing = false;
      }
    }
    const snapshot = memorySnapshotSchema.parse(native);
    return {
      snapshot: {
        ...snapshot,
        enabled: this.settings.enabled && snapshot.enabled,
      },
    };
  }
  private async backend(execution: string, source: string): Promise<string> {
    let localFound = false;
    for (const directory of [...new Set([execution, source])]) {
      if (localFound) break;
      for (const name of ["config.yml", "config.yaml"]) {
        const value = await this.readBackend(
          join(directory, ".bosagent", name),
        );
        if (value.backend) return value.backend;
        if (value.exists) {
          localFound = true;
          break;
        }
      }
    }
    for (const name of ["config.yml", "config.yaml"]) {
      const value = await this.readBackend(
        join(this.paths.ompConfigDirectory, name),
      );
      if (value.backend) return value.backend;
      if (value.exists) break;
    }
    return "mnemopi";
  }
  private async readBackend(
    path: string,
  ): Promise<{ exists: boolean; backend?: string }> {
    try {
      const decoded: unknown = load(await readFile(path, "utf8"));
      if (
        decoded != null &&
        (typeof decoded !== "object" || Array.isArray(decoded))
      )
        throw new Error("memory.readFailed");
      const config = decoded as
        | { memory?: { backend?: unknown }; "memory.backend"?: unknown }
        | undefined;
      if (
        config?.memory != null &&
        (typeof config.memory !== "object" || Array.isArray(config.memory))
      )
        throw new Error("memory.readFailed");
      const backend = config?.["memory.backend"] ?? config?.memory?.backend;
      if (backend !== undefined && typeof backend !== "string")
        throw new Error("memory.readFailed");
      return { exists: true, backend };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        return { exists: false };
      throw new Error("memory.readFailed");
    }
  }
  async close() {
    this.route.abort();
    await this.queue.catch(() => undefined);
    await this.bridge.close();
  }
}

export async function createDesktopMemory(
  runtime: OmpRuntimePaths,
  paths: OmpDataPaths,
  binding: () => BindingSnapshot,
  subscribe: (changed: () => void) => () => void,
  isBusy: () => boolean,
  log?: Pick<DesktopLogSink, "record">,
) {
  const namespace = hash(paths.userDataRoot);
  const identity = () => pcMemoryIdentity(binding());
  let currentIdentity = identity();
  const namespaceRoot = join(await realpath(homedir()).catch(() => homedir()), ".bosagent", "memory", namespace);
  const process = new GlobalMemoryProcess(runtime, namespaceRoot);
  let management: MemoryManagement | undefined = undefined;
  const bridge = new GlobalMemoryBridge(
    process,
    () => {
      const value = identity();
      return value ? hash(namespace + value) : null;
    },
    (changed) =>
      subscribe(() => {
        const nextIdentity = identity();
        if (nextIdentity === currentIdentity) return;
        currentIdentity = nextIdentity;
        changed();
        management?.identityChanged();
      }),
  );
  management = new MemoryManagement(
    paths,
    process,
    bridge,
    identity,
    namespace,
    isBusy,
    log,
    namespaceRoot,
  );
  await management.initialize();
  try {
    await bridge.start();
  } catch {
    management.unavailable();
    console.warn("BOSAGENT_GLOBAL_MEMORY_UNAVAILABLE");
  }
  return management;
}
