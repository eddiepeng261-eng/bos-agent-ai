import { agentCommandSchema, type AgentCommand } from "../shared/agent";
import { composerInput } from "../shared/composer-shortcuts";

export function encodeAgentCommand(command: AgentCommand) {
  if (command.action === "prompt" || command.action === "steer" || command.action === "followUp") {
    const { choices } = composerInput(command.text);
    if (choices.length) return agentCommandSchema.parse({ ...command, shortcuts: choices });
  }
  return agentCommandSchema.parse(command);
}
