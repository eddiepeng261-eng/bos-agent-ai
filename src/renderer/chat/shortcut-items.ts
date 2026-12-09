import type { ShortcutCopy } from "./shortcut-copy";
import type { FileAttachment } from "../../shared/attachments";
import type { Suggestion } from "./SuggestList";

export function referenceItems(
  keyword: string,
  draft: readonly FileAttachment[],
  history: readonly FileAttachment[],
  canAttach: boolean,
  copy: ShortcutCopy,
  scene: "chat" | "work",
): Suggestion[] {
  const matches = (label: string) => label.toLocaleLowerCase().includes(keyword.toLocaleLowerCase());
  const attachments = new Map([...history, ...draft].map(file => [file.id, file]));
  const draftIds = new Set(draft.map(file => file.id));
  return [
    ...(canAttach && (!keyword || matches("添加附件 Add attachment")) ? [
      { id: "add-attachment", label: copy.add, hint: copy.picker, symbol: "@" },
    ] : []),
    ...[...attachments.values()].filter(file => matches(file.name)).map(file => {
      const extension = /\.([\p{L}\p{N}]{1,12})$/u.exec(file.name)?.[1]?.toUpperCase();
      const origin = draftIds.has(file.id) ? copy.draftFile : scene === "work" ? copy.workFile : copy.chatFile;
      return {
        id: `attachment:${file.id}`, label: file.name,
        hint: extension ? `${origin} · ${extension}` : origin,
        symbol: "@",
        choice: { kind: "attachment" as const, id: file.id, label: file.name },
      };
    }),
  ];
}

export function computerMentionItems(
  query: string, canUseApps: boolean, desktopEnabled: boolean, copy: ShortcutCopy, t: (key: string) => string,
): Suggestion[] {
  const needle = query.trim().toLocaleLowerCase();
  const items: Suggestion[] = [
    { id: "target:Browser", label: t("computerUse.mentionBrowser"), hint: canUseApps ? copy.browser : copy.appMode, symbol: "@", disabled: !canUseApps },
    { id: "target:Computer", label: t("computerUse.mentionComputer"), hint: canUseApps ? copy.computer : copy.appMode, symbol: "@", disabled: !canUseApps || !desktopEnabled },
    { id: "target:Chrome", label: t("computerUse.mentionChrome"), hint: copy.chrome, symbol: "@", disabled: true },
  ];
  return items.filter(item => !needle || item.label.toLocaleLowerCase().includes(needle) ||
    item.id.slice("target:".length).toLocaleLowerCase().includes(needle));
}
