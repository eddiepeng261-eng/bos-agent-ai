import type { AgentCommand } from "../../shared/agent.js";
import type { SessionKind } from "../../shared/chat.js";
export function guardChatAgentCommand<T extends AgentCommand>(
  command: T,
  kind: SessionKind,
): T & { mode?: "ask" | "agent" | "plan" } {
  if (kind !== "chat") return command;
  if (command.action === "prompt" || command.action === "followUp") {
    if (command.folderIds?.length)
      throw new Error("普通 Chat 暂不支持文件夹。");
    if (
      (command.mode && command.mode !== "ask") ||
      (command.strategy && command.strategy !== "single") ||
      ("expertId" in command && command.expertId) ||
      command.mentionPaths?.length ||
      command.attachmentPaths?.length
    )
      throw new Error("Chat 仅支持普通 Ask 和所属附件。");
    return { ...command, mode: "ask" } as T;
  }
  if (
    ![
      "stop",
      "sendQueued",
      "withdrawQueued",
      "selectModel",
      "setDefaultModel",
      "setImageModel",
      "setThinking",
      "state",
      "config",
      "respond",
    ].includes(command.action)
  )
    throw new Error("聊天不支持此执行操作。");
  return command;
}
