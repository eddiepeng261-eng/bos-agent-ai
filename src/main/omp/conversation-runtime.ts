import { composerInput } from "../../shared/composer-shortcuts";
import type { OmpSessionHost } from "./session-host";
import type { OmpDesktopProjection } from "./desktop-projection";
import type { OmpConversationOptions } from "./conversation-contract";
import type { ExpertStore } from "../experts/expert-store";
import { guardChatAgentCommand } from "./chat-guards";
import { steerRunChanged } from "./conversation-steer";
import { requireSavedSessionModel } from "./session-credentials";

/** Runtime preparation and model selection for the Main-owned conversation. */
export function conversationRuntime(options: {
  desktop: OmpDesktopProjection;
  host(): Promise<OmpSessionHost>;
  activeHost(): OmpSessionHost | undefined;
  experts: ExpertStore;
  providers(): Promise<string[]>;
  events: Map<string, Promise<void>>;
}): Pick<
  OmpConversationOptions,
  | "host"
  | "normalizeCommand"
  | "prepareExpert"
  | "flushRuntimeEvents"
  | "persistPendingPrompt"
  | "selectionFor"
> {
  const desktopProjection = options.desktop;
  const getOmpSessionHost = options.host;
  const configuredProviders = options.providers;
  const experts = options.experts;
  return {
    host: {
      preflightCredentials: async (selection) =>
        (await getOmpSessionHost()).preflightCredentials(selection),
      resumeSession: async (id, selection, profile) =>
        (await getOmpSessionHost()).resumeSession(id, selection, profile),
      prompt: async (id, text, images, runId, origin) =>
        (await getOmpSessionHost()).prompt(
          id,
          text,
          undefined,
          images,
          runId,
          origin,
        ),
      steer: (id, text, images, origin) =>
        options.activeHost()?.steer(id, text, images, origin) ??
        getOmpSessionHost().then(host => host.steer(id, text, images, origin)),
      steerGuard: id => options.activeHost()?.steerGuard(id) ?? (() => { throw steerRunChanged(); }),
      followUp: async (id, text, images, origin) =>
        (await getOmpSessionHost()).followUp(id, text, images, origin),
      stopSession: async (id) => (await getOmpSessionHost()).stopExecution(id),
      releaseScheduledSession: async (id) =>
        (await getOmpSessionHost()).releaseScheduledSession(id),
      compactSession: async (id) =>
        (await getOmpSessionHost()).compactSession(id),
      navigateSession: async (id, entryId) =>
        (await getOmpSessionHost()).navigateSession(id, entryId),
      forkSession: async (id, entryId, position) =>
        (await getOmpSessionHost()).forkSession(id, entryId, position),
      abortSession: async (id) => (await getOmpSessionHost()).abortSession(id),
    },
    normalizeCommand: async (command) => {
      const record = await desktopProjection.index.get(command.sessionId);
      if (!record) throw new Error("Session was not found");
      if (record.archivedAt) throw new Error("已归档会话不能发送消息。");
      const text = composerInput(command.text).text;
      if (command.action === "prompt")
        await desktopProjection.prepareSessionWorkspace(record.sessionId, text);
      // The first admitted text is the session's own title from now on. The
      // sidebar must not have to guess it from a journal read at render time.
      if (command.action === "prompt" || command.action === "followUp")
        await desktopProjection.index.deriveTitle(record.sessionId, text);
      return guardChatAgentCommand(command, record.kind);
    },
    prepareExpert: async (command) => {
      if (
        (await desktopProjection.index.get(command.sessionId))?.kind === "chat"
      )
        return;
      const wasFrozen = (
        await desktopProjection.workspace({ action: "list" })
      ).sessions.find((item) => item.id === command.sessionId)?.expertFrozen;
      await desktopProjection.freezeExpert(
        command.sessionId,
        command.expertId,
        experts,
      );
      if (!wasFrozen && options.activeHost()?.isActive(command.sessionId))
        await options.activeHost()?.stopSession(command.sessionId);
    },
    flushRuntimeEvents: async (sessionId) => {
      // Projection work is serialized asynchronously. Finish the previous
      // native terminal frames before reserving a new run for this session.
      await options.events.get(sessionId);
    },
    persistPendingPrompt: (sessionId, pending) =>
      desktopProjection.index
        .savePendingPrompt(sessionId, pending)
        .then(() => undefined),
    selectionFor: async (sessionId) => {
      const saved = (await desktopProjection.index.get(sessionId))
        ?.modelSelection;
      if (saved) return requireSavedSessionModel(saved);
      const config = await desktopProjection.modelConfig(
        await configuredProviders(),
      );
      const preferred =
        (await desktopProjection.index.get(sessionId))?.kind === "chat"
          ? undefined
          : (await desktopProjection.expertSnapshot(sessionId))?.preferredModel;
      if (
        preferred &&
        config.models.some(
          (model) =>
            model.provider === preferred.provider &&
            model.id === preferred.model,
        )
      )
        return {
          provider:
            preferred.provider as import("../../shared/omp-connections.js").OmpModelSelection["provider"],
          modelId: preferred.model,
        };
      if (!config.provider || !config.model)
        throw new Error("请先在原模型设置中选择供应商和模型。");
      return { provider: config.provider, modelId: config.model };
    },
  };
}
