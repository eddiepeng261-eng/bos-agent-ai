import type { InteractionMode } from "./agent";
import { INIT_AGENTS_PROMPT } from "./plan";
import { REVIEW_TURN_PROMPT } from "./review";

export const SLASH_COMMANDS = [
  { id: "plan", label: "/plan", hint: "切到 Plan，可带后随文本发送" },
  { id: "ask", label: "/ask", hint: "切到 Ask，可带后随文本发送" },
  { id: "init", label: "/init", hint: "起草 AGENTS.md，不改文件" },
  { id: "review", label: "/review", hint: "只读评审本次变更" },
  { id: "compact", label: "/compact", hint: "压缩当前会话上下文" },
  { id: "status", label: "/status", hint: "查看模式、权限档和分支", hidden: true },
] as const;

export type SlashCommandId = (typeof SLASH_COMMANDS)[number]["id"];

export type ParsedSlash =
  | { id: "plan" | "ask"; rest: string }
  | { id: "init" | "review" | "compact" | "status" };

const availableCommands = SLASH_COMMANDS.filter((item) => !("hidden" in item && item.hidden));
const COMMAND_IDS = new Set<string>(availableCommands.map((item) => item.id));

export function parseSlashCommand(text: string): ParsedSlash | null {
  const match = text
    .trim()
    .match(/^\/(plan|ask|init|review|compact|status)(?:\s+([\s\S]*))?$/i);
  if (!match || !isKnownSlashName(match[1]!)) return null;
  const id = match[1]!.toLowerCase() as SlashCommandId;
  const rest = (match[2] ?? "").trim();
  if (id === "plan" || id === "ask") return { id, rest };
  return { id };
}

export function slashQuery(text: string): string | null {
  if (!text.startsWith("/")) return null;
  if (text.includes("\n")) return null;
  const body = text.slice(1);
  if (body.includes(" ")) return null;
  return body.toLowerCase();
}

export function matchingSlashCommands(text: string) {
  const query = slashQuery(text);
  if (query == null) return [];
  return availableCommands.filter(
    (item) => item.id.startsWith(query) || item.label.slice(1).startsWith(query),
  );
}

export function isKnownSlashName(name: string): boolean {
  return COMMAND_IDS.has(name.toLowerCase());
}

export function slashPrefill(id: SlashCommandId): {
  mode?: InteractionMode;
  text: string;
  send: boolean;
} {
  if (id === "init")
    return { mode: "ask", text: INIT_AGENTS_PROMPT, send: false };
  if (id === "review")
    return { mode: "ask", text: REVIEW_TURN_PROMPT, send: false };
  if (id === "plan") return { mode: "plan", text: "", send: false };
  if (id === "ask") return { mode: "ask", text: "", send: false };
  return { text: "", send: false };
}
