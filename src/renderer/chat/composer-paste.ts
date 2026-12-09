import type { Editor } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { composerInput } from "../../shared/composer-shortcuts";
import { chatComposerDocument, chatComposerText } from "./chat-composer-document";
import { TextSelection } from "@tiptap/pm/state";

export type EditorScene = "chat" | "work" | "message-edit";
export function serializeComposer(editor: Editor, doc: Node, scene: EditorScene): string {
  return scene === "work" ? editor.markdown!.serialize(doc.toJSON()) : chatComposerText(doc);
}
export function fitsComposer(value: string, maxLength: number): boolean {
  const visible = value.includes("[bos-ref:") ? composerInput(value).text : value;
  return value.length <= 100000 && visible.length <= maxLength;
}

/** Build against the live selection without publishing intermediate probes or undo entries. */
function pasteTransaction(editor: Editor, text: string, scene: EditorScene): Transaction {
  if (editor.isActive("codeBlock") || editor.isActive("code") || editor.state.selection.$from.parent.type.spec.code)
    return editor.state.tr.insertText(text);
  const parsed = scene === "work" ? editor.markdown!.parse(text) : chatComposerDocument(text, scene === "message-edit");
  const blocks = parsed.content ?? [];
  const chain = editor.chain().setMeta("preventDispatch", true);
  if (blocks.length === 1 && blocks[0]?.type === "paragraph" && blocks[0].content?.length) {
    chain.insertContent(blocks[0].content);
  } else if (scene !== "work") {
    chain.insertContent(blocks);
  } else {
    chain.insertContent(text, { contentType: "markdown" });
  }
  let result!: Transaction;
  chain.command(({ tr }) => { result = tr; return true; }).run();
  return result.setMeta("preventDispatch", false);
}

function prefix(text: string, length: number): string {
  // Limits use UTF-16 units, but a truncation must never split a surrogate pair.
  if (length > 0 && /[\uD800-\uDBFF]/.test(text[length - 1]!) && /[\uDC00-\uDFFF]/.test(text[length] ?? "")) length--;
  return text.slice(0, length);
}

function preserveHtmlSource(text: string): string {
  return text.replace(/<!--([\s\S]*?)-->|<!doctype\b[^>]*>|<\/?[a-z][^>]*>/gi, tag =>
    tag.replace(/</g, "&lt;").replace(/>/g, "&gt;"),
  );
}

/** Pastes beyond this many lines fold into an expandable block, like a command line. */
const PASTE_FOLD_MIN_LINES = 6;

/** Insert the verbatim text as one expandable pasted-text block, numbered after existing ones. */
function foldPasteTransaction(editor: Editor, text: string): Transaction | null {
  const nodeType = editor.schema.nodes.pastedText;
  if (!nodeType) return null;
  let index = 1;
  editor.state.doc.descendants((node) => {
    if (node.type === nodeType) index++;
  });
  const chip = nodeType.create({ index }, editor.schema.text(text));
  let result!: Transaction;
  editor.chain()
    .setMeta("preventDispatch", true)
    .command(({ tr }) => {
      // An empty paragraph at the cursor becomes the chip; otherwise split around it.
      const { $from } = tr.selection;
      if ($from.parent.type.name === "paragraph" && $from.parent.content.size === 0 && $from.parentOffset === 0)
        tr.replaceWith($from.before(), $from.after(), chip);
      else tr.replaceSelectionWith(chip, false);
      // Keep typing after the folded block, like a command line after its chip.
      let after = -1;
      tr.doc.descendants((node, pos) => {
        if (node.type === nodeType && node.attrs.index === index) after = pos + node.nodeSize;
      });
      if (after >= 0) {
        if (after >= tr.doc.content.size)
          tr.insert(after, editor.schema.nodes.paragraph!.create());
        tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(after, tr.doc.content.size))));
      }
      result = tr;
      return true;
    })
    .run();
  return result;
}

/** Keep a fitting clipboard prefix, accounting for replaced text and Markdown overhead. */
export function pasteComposer(editor: Editor, text: string, scene: EditorScene, maxLength: number): boolean {
  const fits = (tr: Transaction) => fitsComposer(serializeComposer(editor, tr.doc, scene), maxLength);
  // Bound parsing work even when the clipboard contains a multi-megabyte file.
  const bounded = prefix(text, 100000);
  // Fold large multi-line pastes into one expandable block; code contexts keep the verbatim text.
  if (
    bounded.split("\n").length >= PASTE_FOLD_MIN_LINES &&
    !editor.isActive("codeBlock") &&
    !editor.isActive("code") &&
    !editor.state.selection.$from.parent.type.spec.code
  ) {
    const folded = foldPasteTransaction(editor, bounded);
    if (folded && fits(folded)) {
      editor.view.dispatch(folded.scrollIntoView());
      return bounded.length < text.length;
    }
  }
  const preserveMarkup = scene === "work" && !editor.isActive("codeBlock") && !editor.isActive("code");
  const pasteText = preserveMarkup ? preserveHtmlSource(bounded) : bounded;
  const full = pasteTransaction(editor, pasteText, scene);
  if (fits(full)) {
    editor.view.dispatch(full.scrollIntoView());
    return bounded.length < text.length;
  }
  let low = 1, high = bounded.length - 1;
  let accepted: Transaction | undefined;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const part = prefix(bounded, middle);
    const candidateText = preserveMarkup ? preserveHtmlSource(part) : part;
    const candidate = part ? pasteTransaction(editor, candidateText, scene) : undefined;
    if (!candidate || fits(candidate)) {
      if (candidate) accepted = candidate;
      low = middle + 1;
    } else high = middle - 1;
  }
  if (accepted) editor.view.dispatch(accepted.scrollIntoView());
  return true;
}
