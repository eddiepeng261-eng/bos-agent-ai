import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import type {
  SkillCommand,
  SkillResult,
  SkillInstallParams,
  SkillSearchParams,
} from "../../shared/skills";
import { SkillStore } from "./store";
import { knownSkillRoots, scanSkillDirectories } from "./scan";
import { SkillHubClient } from "./skillhub";
import { inspectSkillTree } from "./files";
import type { HostDiagnosticsAdapter } from "../diagnostics/host-adapter";
import { diagnosticsSessionReference } from "../diagnostics/omp-adapter";

export class SkillService {
  readonly store: SkillStore;
  private candidates = new Map<
    string,
    { path: string; hash: string; expires: number; source: string }
  >();
  private operations = new Map<string, AbortController>();
  constructor(
    private readonly options: {
      hostRoot: string;
      changed: () => void;
      project: (sessionId: string) => Promise<string | null>;
      chooseDirectory: () => Promise<string | null>;
      reveal: (path: string) => void;
      client?: SkillHubClient;
      diagnostics?: HostDiagnosticsAdapter;
    },
  ) {
    this.store = new SkillStore(options.hostRoot, options.changed);
  }
  private get client() {
    return this.options.client ?? new SkillHubClient();
  }
  private async project(scope: "global" | "project", sessionId?: string) {
    if (scope === "global") return null;
    const project = sessionId ? await this.options.project(sessionId) : null;
    if (!project)
      throw new Error("Choose a project or explicitly install globally.");
    return project;
  }
  async execute(command: SkillCommand): Promise<SkillResult> {
    if (command.action === "list") return { snapshot: await this.store.list() };
    if (command.action === "detail")
      return { detail: { markdown: await this.store.readDocument(command.id) } };
    if (command.action === "browse")
      return { catalog: await this.client.browse(command.scene, command.page) };
    if (command.action === "cancel") {
      this.operations.get(command.operationId)?.abort();
      return {};
    }
    if (command.action === "scan") {
      const folder = command.chooseFolder
        ? await this.options.chooseDirectory()
        : null;
      if (command.chooseFolder && !folder) return {};
      const scan = await scanSkillDirectories(
        folder
          ? [{ path: folder, source: "Local" }]
          : knownSkillRoots(
              command.sessionId
                ? await this.options.project(command.sessionId)
                : null,
            ),
      );
      this.candidates.clear();
      for (const candidate of scan.candidates) {
        try {
          const data = await inspectSkillTree(candidate.path);
          this.candidates.set(candidate.id, {
            path: data.root,
            hash: data.hash,
            expires: Date.now() + 10 * 60_000,
            source: candidate.source,
          });
        } catch {
          /* The import revalidates; unreadable candidates cannot commit. */
        }
      }
      return { scan };
    }
    if (command.action === "reveal") {
      const entry = (await this.store.list()).entries.find(
        (entry) => entry.id === command.id,
      );
      if (!entry) throw new Error("Skill no longer exists.");
      this.options.reveal(entry.location);
      return {};
    }
    if (command.action === "setEnabled" || command.action === "remove") {
      const operationId = randomUUID();
      try {
        if (command.action === "setEnabled")
          await this.store.setEnabled(
            command.id,
            command.enabled,
            command.revision,
          );
        else await this.store.remove(command.id, command.revision);
        this.record(operationId, "succeeded");
      } catch (error) {
        this.record(operationId, "failed");
        throw error;
      }
    } else {
      if (this.operations.has(command.operationId) || this.operations.size >= 8)
        throw new Error("Skill installation is already running.");
      const controller = new AbortController();
      this.operations.set(command.operationId, controller);
      try {
        const project = await this.project(command.scope, command.sessionId);
        if (command.action === "import") {
          const candidate = this.candidates.get(command.candidateId);
          if (!candidate || candidate.expires < Date.now())
            throw new Error("Scan result expired. Scan again.");
          if ((await inspectSkillTree(candidate.path)).hash !== candidate.hash)
            throw new Error("Skill changed after scanning. Scan again.");
          await this.store.importLocal(
            candidate.path,
            command.mode,
            project,
            command.revision,
            () => !controller.signal.aborted,
            candidate.source,
          );
        } else
          await this.store.installPackage(
            await this.client.download(command.slug, controller.signal),
            project,
            command.revision,
            () => !controller.signal.aborted,
          );
        this.record(command.operationId, "succeeded", command.sessionId);
      } catch (error) {
        this.record(
          command.operationId,
          controller.signal.aborted ? "cancelled" : "failed",
          command.sessionId,
        );
        throw error;
      } finally {
        this.operations.delete(command.operationId);
      }
    }
    return { snapshot: await this.store.list() };
  }
  async search(params: SkillSearchParams, signal?: AbortSignal) {
    const catalog = await this.client.browse(null, params.page, signal);
    const term = params.query.toLocaleLowerCase();
    return {
      ...catalog,
      items: catalog.items.filter((item) =>
        `${item.id} ${item.name} ${item.description}`
          .toLocaleLowerCase()
          .includes(term),
      ),
      searchScope:
        "Only the fetched page is searched. Use page to browse more results.",
    };
  }
  async installFromAgent(
    sessionId: string,
    params: SkillInstallParams,
    canCommit: () => boolean,
    signal: AbortSignal,
  ) {
    if (params.source === "skillhub" && params.mode !== "copy")
      throw new Error("SkillHub packages must be installed as a managed copy.");
    const operationId = randomUUID();
    const project = await this.project(params.scope, sessionId);
    const revision = (await this.store.list()).revision;
    try {
      const entry =
        params.source === "local"
          ? await this.store.importLocal(
              this.absolutePath(params.target),
              params.mode,
              project,
              revision,
              canCommit,
            )
          : await this.store.installPackage(
              await this.client.download(params.target, signal),
              project,
              revision,
              canCommit,
            );
      this.record(operationId, "succeeded", sessionId);
      return {
        id: entry.id,
        name: entry.name,
        installed: true,
        enabled: entry.enabled,
        applyHint:
          "Saved in Settings → Skill collection. It becomes available on the next Work request after this turn settles.",
      };
    } catch (error) {
      this.record(
        operationId,
        signal.aborted || !canCommit() ? "cancelled" : "failed",
        sessionId,
      );
      throw error;
    }
  }
  private absolutePath(path: string) {
    if (!isAbsolute(path))
      throw new Error(
        "Local Skill installation needs an absolute directory path.",
      );
    return path;
  }
  private record(
    operationId: string,
    outcome: "succeeded" | "failed" | "cancelled",
    sessionId?: string,
  ) {
    this.options.diagnostics?.recordCapability(
      {
        hostOperationId: operationId,
        ...(sessionId
          ? { sessionId: diagnosticsSessionReference(sessionId) }
          : {}),
      },
      {
        capabilityId: operationId,
        kind: "store",
        phase: outcome === "cancelled" ? "revoke" : "commit",
        outcome: outcome === "cancelled" ? "succeeded" : outcome,
      },
    );
  }
  close() {
    for (const controller of this.operations.values()) controller.abort();
    this.operations.clear();
    this.candidates.clear();
  }
}
