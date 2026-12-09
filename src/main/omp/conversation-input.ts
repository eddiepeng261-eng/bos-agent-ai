import { composerInput } from "../../shared/composer-shortcuts";
import type { OmpAttachmentService } from "../attachment-service";
import type { FolderReferenceStore } from "../folder-references";
import type { OmpDesktopProjection } from "./desktop-projection";
import type { OmpSessionHost } from "./session-host";
import type { ConversationCommand, OmpConversationOptions } from "./conversation-contract";

function submissionInput(command: ConversationCommand, kind: "chat" | "work" | undefined) {
  const shortcuts = composerInput(command.text, kind);
  const separateIds = new Set(command.attachmentIds);
  const attachmentIds = [...new Set([
    ...separateIds,
    ...shortcuts.choices.filter(choice => choice.kind === "attachment").map(choice => choice.id),
  ])];
  const referenceRanges = shortcuts.referenceRanges?.map(range =>
    range.choice?.kind === "attachment" && separateIds.has(range.choice.id)
      ? { ...range, attachedSeparately: true as const }
      : range);
  return { ...shortcuts, attachmentIds, referenceRanges };
}

export function conversationInput(options: {
  shortcutSkills(ids: readonly string[], sessionId: string): Promise<{ id: string; name: string; body: string }[]>;
  shortcutMcp(): Promise<import("../../shared/mcp").McpSnapshotView>;
  desktop: OmpDesktopProjection;
  attachments: OmpAttachmentService;
  folders: FolderReferenceStore;
  host(): Promise<OmpSessionHost>;
}): Pick<OmpConversationOptions, "beforeDispatch" | "afterAccepted" | "describeQueuedAttachments" | "describeQueuedFolders" | "prepareInput"> {
  const { desktop, attachments } = options;
  return {
    beforeDispatch: async (command, _deliveryId, checkCurrent, _started, capacityRejection) => {
      if (!capacityRejection) return;
      const kind = (await desktop.index.get(command.sessionId))?.kind;
      const { attachmentIds } = submissionInput(command, kind);
      if (attachmentIds.length) {
        checkCurrent();
        await attachments.attachPending(command.sessionId, attachmentIds, kind === "chat");
      }
    },
    afterAccepted: async (command) => {
      await attachments.completePrompt(command.sessionId, command.attachmentIds ?? []);
    },
    describeQueuedAttachments: (sessionId, ids) =>
      attachments.describeQueued(sessionId, ids),
    describeQueuedFolders: async (sessionId, ids) =>
      (await options.folders.resolve(sessionId, ids)).map(
        ({ id, name }) => ({ id, kind: "folder" as const, name, access: "pc_local" as const }),
      ),
    prepareInput: async (command) => {
      const record = await desktop.index.get(command.sessionId);
      const shortcuts = submissionInput(command, record?.kind);
      if (shortcuts.choices.some(choice => choice.kind === "unresolved-conversation"))
        throw new Error("请先移除未准备好的会话引用");
      if (command.shortcuts && JSON.stringify(command.shortcuts) !== JSON.stringify(shortcuts.choices))
        throw new Error("快捷方式与消息草稿不一致");
      if (shortcuts.choices.some(choice => choice.kind === "conversation"))
        throw new Error("此会话引用在本地版不可用，请移除后重试。");
      const sections: string[] = [];
      const skillIds = shortcuts.choices.filter(choice => choice.kind === "skill").map(choice => choice.id);
      if (record?.kind === "work" && skillIds.length) {
        const selected = await options.shortcutSkills(skillIds, command.sessionId);
        sections.push("Skills explicitly selected for this turn. Existing permissions still apply.",
          JSON.stringify(selected).replaceAll("<", "\\u003c"));
      }
      const serverIds = shortcuts.choices.filter(choice => choice.kind === "mcp").map(choice => choice.id);
      if (serverIds.length) {
        if (record?.kind === "chat" || command.mode === "ask" || command.mode === "plan")
          throw new Error("当前模式无法选择 MCP 服务");
        const { servers } = await options.shortcutMcp();
        if (serverIds.some(id => !servers.some(server => server.name === id && server.enabled &&
          (!server.oauth || server.oauth.status === "logged_in"))))
          throw new Error("所选 MCP 服务已不可用");
        sections.push("Prefer these user-selected MCP servers when relevant. Existing approval and tool permissions still apply.",
          JSON.stringify(serverIds).replaceAll("<", "\\u003c"));
      }
      const referenceContext = sections.join("\n");
      const { attachmentIds, referenceRanges } = shortcuts;
      const folderIds = command.folderIds ?? [];
      if (record?.kind === "chat" && folderIds.length)
        throw new Error("普通 Chat 暂不支持文件夹。");
      const folders = !folderIds.length
        ? []
        : await options.folders.resolve(command.sessionId, folderIds);
      const folderContext = folders.map(({ name, path }) => ({ name, path }));
      const presentation = referenceRanges ? {
        referenceRanges,
        submissionId: ("requestId" in command ? command.requestId : undefined) ??
          ("queueId" in command ? command.queueId : undefined),
      } : undefined;
      return record?.kind === "chat"
        ? attachments.prepareChatPrompt(
            command.sessionId,
            shortcuts.text,
            attachmentIds,
            referenceContext,
            presentation,
          )
        : attachments.preparePrompt(
            command.sessionId,
            shortcuts.text,
            attachmentIds,
            command.mentionPaths?.length
              ? await (
                  await options.host()
                ).workspaceDirectory(command.sessionId)
              : "",
            command.mentionPaths ?? [],
            false,
            folderContext,
            referenceContext,
            presentation,
          );
    },
  };
}
