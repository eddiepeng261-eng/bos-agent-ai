import { composerInput } from "./composer-shortcuts";
import { parseSlashCommand } from "./slash";

export function pendingWorkCommand(markdown: string) {
  const parsed = composerInput(markdown);
  const choice = parsed.choices.find(item => item.kind === "command");
  return choice ? parseSlashCommand(`/${choice.id}`) : null;
}
