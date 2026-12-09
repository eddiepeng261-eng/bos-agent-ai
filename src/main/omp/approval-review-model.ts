import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { OmpRpcClient } from "../../transport/omp-rpc-client";
import { projectOmpFrame } from "../../transport/omp-event-projector";
import type { OmpModelSelection } from "../../shared/omp-connections";
import { resolveSessionCredentials } from "./session-credentials";
import type { CredentialStore } from "../credential-store";
import type { CustomOpenAiCompatibleConnectionService } from "./custom-openai-compatible-service";
import type { OmpModelGateway } from "./model-gateway";
import { prepareChatRuntime } from "./chat-runtime";
import { buildDoctorSeatbeltProfile, MACOS_SANDBOX_EXEC } from "./doctor-seatbelt";
import { APPROVAL_REVIEW_POLICY } from "./approval-review-policy";
import { approvalReviewInput, parseApprovalReview, type ApprovalReviewResult } from "./approval-review-policy";
import type { ToolCard } from "../../shared/agent";
import type { OmpHistoryReply } from "../../shared/omp-events";
import { privateDaemonEnvironment, ownPrivateDaemon, waitPrivateDaemon } from "./private-daemon";

export type ApprovalReviewRuntime = { bunPath: string; ompCliPath: string; runtimeDirectory: string };
export type ApprovalReviewModelDependencies = {
  paths: { hostRoot: string };
  credentialStore: Pick<CredentialStore, "get">;
  modelGateway?: OmpModelGateway;
  hasOAuthCredential?: (provider: string) => Promise<boolean>;
  oauthEnvironment?: (id: string, provider: string) => Promise<Record<string, string> | null>;
  detachOAuth?: (id: string) => Promise<void>;
  getCustomConnectionService?: () => Promise<Pick<CustomOpenAiCompatibleConnectionService, "resolveForSession" | "resolveChatModelDefinition">>;
};

export type ApprovalReviewOutcome = ApprovalReviewResult & { stop?: boolean };
type PendingReview = { controller: AbortController; done: Promise<void>; finish(): void };
export class ApprovalReviewModel {
  private closed = false;
  private readonly active = new Map<string, Set<PendingReview>>();
  private readonly denials = new Map<string, { runId: string; count: number; cached: Map<string, ApprovalReviewResult> }>();
  constructor(private readonly deps: ApprovalReviewModelDependencies & { approvalReviewRuntime?: ApprovalReviewRuntime },
    private readonly infer = runApprovalReviewModel) {}

  async review(sessionId: string, runId: string, selection: OmpModelSelection, tool: ToolCard,
    workspacePath: string | undefined, sandboxed: boolean, history: () => Promise<OmpHistoryReply>,
    recentActions: readonly string[] = []): Promise<ApprovalReviewOutcome> {
    const runtime = this.deps.approvalReviewRuntime;
    if (this.closed || !runtime) throw new Error("Automatic reviewer runtime is unavailable");
    const previous = this.denials.get(sessionId);
    const run = previous?.runId === runId ? previous : { runId, count: 0, cached: new Map<string, ApprovalReviewResult>() };
    if (this.denials.size >= 64 && !this.denials.has(sessionId)) this.denials.delete(this.denials.keys().next().value!);
    this.denials.set(sessionId, run);
    const key = createHash("sha256").update(tool.name).update("\0").update(tool.args).digest("hex");
    const controller = new AbortController();
    let finish!: () => void;
    const done = new Promise<void>(resolve => { finish = resolve; });
    const execution = { controller, done, finish };
    const pending = this.active.get(sessionId) ?? new Set<PendingReview>();
    this.active.set(sessionId, pending); pending.add(execution);
    const timer = setTimeout(() => controller.abort(), 45_000);
    try {
      let result = run.cached.get(key);
      if (!result) {
        const context = await history();
        controller.signal.throwIfAborted();
        const recent = context.messages.slice(-16);
        const message = approvalReviewInput({ tool, workspacePath, sandboxed, recentActions,
          userMessages: recent.filter(item => item.role === "user").map(item => item.text),
          assistantText: recent.filter(item => item.role === "assistant").slice(-3).map(item => item.text).join("\n") });
        result = parseApprovalReview(await this.infer(this.deps, runtime, selection, message, controller.signal));
        controller.signal.throwIfAborted();
        if (result.decision === "deny" && run.cached.size < 32) run.cached.set(key, result);
      }
      run.count = result.decision === "deny" ? run.count + 1 : 0;
      return { ...result, ...(run.count >= 3 ? { stop: true } : {}) };
    } finally {
      clearTimeout(timer); pending.delete(execution); execution.finish();
      if (!pending.size && this.active.get(sessionId) === pending) this.active.delete(sessionId);
    }
  }

  cancel(sessionId: string): void {
    for (const execution of this.active.get(sessionId) ?? []) execution.controller.abort();
    this.denials.delete(sessionId);
  }
  async dispose(): Promise<void> {
    this.closed = true;
    const completions = [...this.active.values()].flatMap(pending => [...pending].map(execution => execution.done));
    for (const id of this.active.keys()) this.cancel(id);
    this.denials.clear();
    await Promise.all(completions);
  }
}

/** One disposable, tool-free native OMP inference. No working chat, project,
 * plugins, skills or MCP are loaded. Auth capabilities are independently scoped. */
export async function runApprovalReviewModel(
  deps: ApprovalReviewModelDependencies, runtime: ApprovalReviewRuntime,
  selection: OmpModelSelection, message: string, signal: AbortSignal,
): Promise<string> {
  const id = randomUUID();
  const root = join(deps.paths.hostRoot, "approval-review", id);
  let child: ReturnType<typeof spawn> | undefined;
  let client: OmpRpcClient | undefined;
  const abort = () => { child?.kill("SIGKILL"); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    signal.throwIfAborted();
    const custom = selection.provider.startsWith("bosagent-custom-")
      ? await (await deps.getCustomConnectionService?.())?.resolveChatModelDefinition?.(selection.provider, selection.modelId)
      : undefined;
    const layout = await prepareChatRuntime({ sessionRoot: root, sessionId: id, selection, customConnection: custom });
    // A model-only reviewer never loads the Chat business tools or memory.
    await writeFile(join(layout.configDirectory, "config.yml"), "memory:\n  backend: off\n", { mode: 0o600 });
    const oauth = await deps.oauthEnvironment?.(id, selection.provider);
    let environment: Record<string, string>;
    if (oauth) environment = oauth;
    else {
      if (!deps.modelGateway) throw new Error("Review model gateway is unavailable");
      const credential = await resolveSessionCredentials(selection, deps);
      environment = await deps.modelGateway.attach(id, selection, credential);
    }
    signal.throwIfAborted();
    const temp = join(root, "temp");
    await mkdir(temp, { recursive: true, mode: 0o700 });
    const policy = join(root, "review-system.md");
    await writeFile(policy, APPROVAL_REVIEW_POLICY, { mode: 0o600 });
    const args = ["--no-env-file", runtime.ompCliPath, "--mode", "rpc-ui", "--approval-mode", "always-ask",
      "--no-tools", "--no-extensions", "--no-skills", "--no-rules", "--no-lsp", "--no-pty", "--no-title", "--no-prewalk",
      "--system-prompt", policy, "--append-system-prompt", " ", "--session-dir", root,
      "--provider", selection.provider, "--model", selection.modelId];
    if (environment.BOSAGENT_MODEL_GATEWAY_URL)
      args.push("--extension", join(runtime.runtimeDirectory, "scripts", "omp-model-gateway-extension.ts"));
    let command = runtime.bunPath, commandArgs = args;
    if (process.platform === "darwin") {
      const broker = environment.BOSAGENT_MODEL_GATEWAY_URL ?? environment.OMP_AUTH_BROKER_URL;
      const profile = buildDoctorSeatbeltProfile({ sessionDirectory: root, tempDirectory: temp,
        homeDirectory: layout.runtimeRoot, bundledRuntimeDirectory: runtime.runtimeDirectory,
        evidenceDirectory: layout.cwd, gatewayPort: broker ? Number(new URL(broker).port) : undefined });
      const profilePath = join(root, "review-seatbelt.sb");
      // Native OAuth inference uses its provider endpoint, while credential
      // refresh remains behind the separately scoped local auth broker.
      await writeFile(profilePath, profile + (oauth ? '\n(allow network-outbound (remote tcp "*:443"))\n' : ""), { mode: 0o600 });
      command = MACOS_SANDBOX_EXEC;
      commandArgs = ["-f", profilePath, runtime.bunPath, ...args];
    }
    signal.throwIfAborted();
    const env: NodeJS.ProcessEnv = {
      ...environment, PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
      HOME: layout.runtimeRoot, USERPROFILE: layout.runtimeRoot,
      TMPDIR: temp, TMP: temp, TEMP: temp, PI_CONFIG_DIR: ".", PI_CODING_AGENT_DIR: layout.configDirectory,
      XDG_CONFIG_HOME: layout.configDirectory, XDG_CACHE_HOME: join(root, "cache"),
      XDG_DATA_HOME: join(root, "data"), XDG_STATE_HOME: join(root, "state"),
    };
    const daemonDirectory = privateDaemonEnvironment(env, root);
    env.PI_O2_MANAGED_TOOLS = "1";
    env.BOSAGENT_OMP_FIXED_EXTENSION_PROFILE = "approval-review";
    child = spawn(command, commandArgs, { cwd: layout.cwd, windowsHide: true, stdio: ["pipe", "pipe", "pipe"], env });
    ownPrivateDaemon(child, runtime.bunPath, daemonDirectory, env);
    child.stderr?.resume(); // Do not persist prompts, provider errors or credentials.
    if (!child.stdout || !child.stdin) throw new Error("Review process pipes are unavailable");
    client = new OmpRpcClient(child.stdout, child.stdin, { defaultTimeoutMs: 15_000 });
    let text = "";
    let resolveReply!: (value: string) => void, rejectReply!: (error: Error) => void;
    const reply = new Promise<string>((resolve, reject) => { resolveReply = resolve; rejectReply = reject; });
    void reply.catch(() => {});
    client.onceFailure(rejectReply);
    const fail = () => rejectReply(new Error("Review process ended before a valid response"));
    child.once("error", fail);
    child.once("exit", fail);
    const onAbort = () => rejectReply(new Error("Review cancelled"));
    signal.addEventListener("abort", onAbort, { once: true });
    client.onFrame(frame => {
      const event = projectOmpFrame(id, frame);
      if (event?.type === "runtime.message" && event.role === "assistant") {
        if (Buffer.byteLength(event.text) > 8192) { rejectReply(new Error("Review output exceeds limit")); abort(); }
        else if (event.phase === "end") text = event.text;
      }
      if (event?.type === "runtime.settled") resolveReply(text);
      if (event?.type === "runtime.tool" || event?.type === "runtime.ui-request") {
        rejectReply(new Error("Review model attempted to use a tool")); abort();
      }
    });
    try {
      await client.negotiateProtocolV2();
      await client.request({ type: "open_session", sessionDir: root, ...selection }, { signal });
      const selected = await client.request<{ provider: string; id: string; baseUrl?: string }>({ type: "set_model", provider: selection.provider, modelId: selection.modelId }, { signal });
      if (selected.provider !== selection.provider || selected.id !== selection.modelId ||
          (environment.BOSAGENT_MODEL_GATEWAY_URL && selected.baseUrl !== environment.BOSAGENT_MODEL_GATEWAY_URL))
        throw new Error("Reviewer model boundary was not established");
      await client.request({ type: "set_thinking_level", level: "off" }, { signal }).catch(() => undefined);
      await client.request({ type: "prompt", message }, { signal });
      return await reply;
    } finally { signal.removeEventListener("abort", onAbort); }
  } finally {
    signal.removeEventListener("abort", abort);
    client?.dispose();
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const running = child;
      await new Promise<void>(resolve => { running.once("close", () => resolve()); running.kill("SIGKILL"); });
    }
    await Promise.allSettled([deps.modelGateway?.detach(id), deps.detachOAuth?.(id)]);
    if (child) await waitPrivateDaemon(child);
    await rm(root, { recursive: true, force: true });
  }
}
