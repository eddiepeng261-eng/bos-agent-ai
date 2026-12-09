import { z } from "zod";
import { MAX_CONVERSATION_TITLE_LENGTH } from "./sdk-mention-candidates";

const sourceFeedIdSchema = z.string().regex(/^[1-9]\d*$/).max(64);

export const shortcutChoiceSchema = z.object({
  kind: z.enum(["attachment", "conversation", "application", "skill", "mcp", "command", "legacy-conversation", "unresolved-conversation"]),
  id: z.string().min(1).max(200),
  label: z.string().min(1).max(MAX_CONVERSATION_TITLE_LENGTH),
  source: z.object({
    feedId: sourceFeedIdSchema,
    through: z.string().max(80).optional(),
  }).strict().optional(),
}).strict();

export type ShortcutChoice = z.infer<typeof shortcutChoiceSchema>;

export const conversationReferenceRangesSchema = z.array(z.object({
  start: z.number().int().nonnegative(),
  end: z.number().int().positive(),
  feedId: sourceFeedIdSchema.optional(),
  choice: shortcutChoiceSchema.omit({ label: true }).optional(),
  attachedSeparately: z.literal(true).optional(),
}).strict()).min(1).max(1000);

export type ConversationReferenceRanges = z.infer<typeof conversationReferenceRangesSchema>;

export function validConversationReferenceRanges(text: string, ranges: unknown): ConversationReferenceRanges | undefined {
  const parsed = conversationReferenceRangesSchema.safeParse(ranges);
  if (!parsed.success) return undefined;
  let end = 0;
  for (const range of parsed.data) {
    if (range.start < end || range.end <= range.start || range.end > text.length ||
        range.end - range.start > MAX_CONVERSATION_TITLE_LENGTH) return undefined;
    end = range.end;
  }
  return parsed.data;
}

const marker = /\[bos-ref:([^\]\s]+)\]/g;

export function shortcutMarker(choice: ShortcutChoice): string {
  return `[bos-ref:${encodeURIComponent(JSON.stringify(choice))}]`;
}

export function parseShortcutMarker(encoded: string): ShortcutChoice | undefined {
  try {
    return shortcutChoiceSchema.parse(JSON.parse(decodeURIComponent(encoded)));
  } catch {
    return undefined;
  }
}

export function composerInput(markdown: string, scene?: "chat" | "work") {
  const choices: ShortcutChoice[] = [];
  const ranges: ConversationReferenceRanges = [];
  let removed = 0;
  const expanded = markdown.replace(marker, (raw, encoded: string, offset: number) => {
    const choice = parseShortcutMarker(encoded);
    if (!choice) return raw;
    const existing = choices.find(item => item.kind === choice.kind && item.id === choice.id);
    if (!existing) choices.push(choice);
    const label = choice.kind === "command" ? `/${choice.id}` :
      choice.kind === "application" ? `@${choice.id}` : choice.label;
    const start = offset - removed;
    const { kind, id, source } = choice;
    const feedId = (kind === "conversation" || kind === "legacy-conversation") ? source?.feedId : undefined;
    if (kind !== "unresolved-conversation" &&
        (scene !== "chat" || kind === "attachment" || kind === "conversation" || kind === "legacy-conversation")) ranges.push({
      start, end: start + label.length,
      ...(feedId ? { feedId } : {}),
      // Old history only records the display span and source Feed. It cannot
      // restore the original read grant or choose a different cutoff.
      ...(kind === "legacy-conversation" ? {} : { choice: { kind, id, ...(source ? { source } : {}) } }),
    });
    removed += raw.length - label.length;
    return label;
  });
  if (!choices.length) return { text: markdown, choices };
  const text = expanded.trim();
  const leading = expanded.length - expanded.trimStart().length;
  const referenceRanges = ranges.map(({ start, end, ...source }) => ({
    ...source,
    start: Math.max(0, start - leading),
    end: Math.min(text.length, end - leading),
  })).filter(({ start, end }) => end > start);
  const validRanges = validConversationReferenceRanges(text, referenceRanges);
  return { text, choices, ...(validRanges ? { referenceRanges: validRanges } : {}) };
}

export function restoreShortcutMarkers(text: string, ranges: ConversationReferenceRanges | undefined): string {
  const valid = validConversationReferenceRanges(text, ranges);
  if (!valid) return text;
  let offset = 0;
  const restored = valid.map(({ start, end, choice, feedId }) => {
    const label = text.slice(start, end);
    const reference: ShortcutChoice = choice
      ? { ...choice, label: choice.kind === "application" ? choice.id : label }
      : { kind: "legacy-conversation", id: String(start), label, ...(feedId ? { source: { feedId } } : {}) };
    const part = text.slice(offset, start) + shortcutMarker(reference);
    offset = end;
    return part;
  });
  return restored.join("") + text.slice(offset);
}

export type ShortcutTrigger = { symbol: "@" | "/" | "#"; keyword: string };

export function composerTrigger(before: string, scene: "chat" | "work"): ShortcutTrigger | null {
  const match = /(?:^|\s)([@/#])([^\s@/#\\]*)$/.exec(before);
  if (!match || (scene === "chat" && match[1] !== "@")) return null;
  return { symbol: match[1] as ShortcutTrigger["symbol"], keyword: match[2]! };
}
