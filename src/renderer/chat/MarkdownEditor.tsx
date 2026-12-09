import { chatComposerDocument, chatComposerText } from "./chat-composer-document";
import { Extension, type Editor } from "@tiptap/core";
import { HardBreak } from "@tiptap/extension-hard-break";
import { Placeholder } from "@tiptap/extension-placeholder";
import { TableKit } from "@tiptap/extension-table";
import { Markdown } from "@tiptap/markdown";
import { Plugin, EditorState, TextSelection } from "@tiptap/pm/state";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { type Ref, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { composerTrigger, type ShortcutChoice, type ShortcutTrigger } from "../../shared/composer-shortcuts";
import { ShortcutSourceNavigation } from "./ShortcutChip";
import { useTranslation } from "react-i18next";
import { fitsComposer, pasteComposer, serializeComposer, type EditorScene } from "./composer-paste";
import { PastedTextNode } from "./pasted-text-node";
import { ShortcutNode } from "./shortcut-node";

export interface MarkdownEditorHandle {
  focus: (options?: { preventScroll?: boolean; atEnd?: boolean }) => void;
  replaceMarkdown: (markdown: string) => void;
  insertMention: (path: string) => void;
  chooseShortcut: (expected: ShortcutTrigger, choice?: ShortcutChoice) => boolean;
  resolveShortcut: (id: string, choice: ShortcutChoice) => void;
}


/** Positions belong to the live document, never to its Markdown serialization. */
function shortcutAtSelection(editor: Editor, scene: EditorScene) {
  if (scene === "message-edit") return null;
  const { empty, $from } = editor.state.selection;
  if (
    !empty ||
    !$from.parent.isTextblock ||
    $from.parent.type.spec.code ||
    $from.marks().some((mark) => mark.type.name === "code")
  )
    return null;
  const before = $from.parent.textBetween(
    0,
    $from.parentOffset,
    "\n",
    "\ufffc",
  );
  const trigger = composerTrigger(before, scene);
  return trigger && { ...trigger, from: $from.pos - trigger.keyword.length - 1, to: $from.pos };
}

/** A full external draft replacement is a new editing history (send/recovery/prefill).
 * Local typing only publishes Markdown; its React echo never replaces the document. */
function replaceDraft(editor: Editor, value: string, scene: EditorScene) {
  editor
    .chain()
    .setMeta("composerExternal", true)
    .setContent(scene === "work" ? value : chatComposerDocument(value, scene === "message-edit"), {
      contentType: scene === "work" ? "markdown" : "json",
      emitUpdate: false,
    })
    .run();
  editor.view.updateState(
    EditorState.create({
      doc: editor.state.doc,
      plugins: editor.state.plugins,
    }),
  );
  editor.commands.setTextSelection(
    Math.max(1, editor.state.doc.content.size - 1),
  );
}

/** Editing Enter is a document operation, separate from the composer's submit key.
 * Empty blocks leave their innermost container and stop carrying inline marks. */
function insertComposerNewline(editor: Editor): boolean {
  const { empty, $from } = editor.state.selection;
  const atEnd = $from.parentOffset === $from.parent.content.size;
  if ($from.parent.type.spec.code) {
    if (empty && atEnd && $from.parent.textContent.endsWith("\n")) {
      return editor
        .chain()
        .deleteRange({ from: $from.pos - 1, to: $from.pos })
        .exitCode()
        .unsetAllMarks()
        .run();
    }
    return editor.commands.newlineInCode();
  }

  // Markdown cells contain one paragraph. Keep a single line break inside a
  // cell; a second consecutive break moves to a paragraph after the table.
  if (["tableCell", "tableHeader"].includes($from.node(-1)?.type.name)) {
    const previous = $from.nodeBefore;
    if (empty && atEnd && previous?.type.name === "hardBreak") {
      let tableDepth = $from.depth - 1;
      while (tableDepth > 0 && $from.node(tableDepth).type.name !== "table")
        tableDepth--;
      if (tableDepth > 0) {
        const afterTable = $from.after(tableDepth);
        return editor
          .chain()
          .deleteRange({ from: $from.pos - 1, to: $from.pos })
          .command(({ tr }) => {
            const position = tr.mapping.map(afterTable);
            tr.insert(position, editor.schema.nodes.paragraph!.create());
            tr.setSelection(TextSelection.create(tr.doc, position + 1));
            tr.setStoredMarks([]);
            return true;
          })
          .run();
      }
    }
    return editor.commands.setHardBreak();
  }

  const emptyBlock =
    empty && $from.parent.isTextblock && $from.parent.content.size === 0;
  return editor
    .chain()
    .command(({ tr }) => {
      if (emptyBlock) tr.setStoredMarks([]);
      return true;
    })
    .first(({ commands }) => [
      () => commands.newlineInCode(),
      () => commands.createParagraphNear(),
      () => commands.splitListItem("listItem"),
      () => commands.liftEmptyBlock(),
      () => emptyBlock && commands.liftListItem("listItem"),
      () => commands.splitBlock({ keepMarks: !emptyBlock }),
    ])
    .run();
}

export function MarkdownEditor({
  value,
  refreshKey,
  disabled,
  placeholder,
  pendingPlaceholder = false,
  maxLength,
  editorRef,
  onChange,
  onMentionQuery,
  onShortcutQuery,
  scene = "work",
  onOpenConversation,
  onKeyDown,
  onPasteFiles,
}: {
  value: string;
  refreshKey: number;
  disabled: boolean;
  placeholder: string;
  pendingPlaceholder?: boolean;
  maxLength: number;
  editorRef?: Ref<MarkdownEditorHandle>;
  onChange: (value: string) => void;
  onMentionQuery?: (query: string | null) => void;
  onShortcutQuery?: (trigger: ShortcutTrigger | null) => void;
  scene?: EditorScene;
  onOpenConversation?: (feedId: string) => void;
  onKeyDown: (event: KeyboardEvent) => void;
  onPasteFiles: (files: File[]) => void;
}) {
  const { t } = useTranslation();
  const [pasteTruncated, setPasteTruncated] = useState(false);
  const latest = useRef({
    onChange,
    onMentionQuery,
    onShortcutQuery,
    scene,
    onKeyDown,
    onPasteFiles,
    placeholder,
    maxLength,
  });
  latest.current = {
    onChange,
    onMentionQuery,
    onShortcutQuery,
    scene,
    onKeyDown,
    onPasteFiles,
    placeholder,
    maxLength,
  };
  function publishTrigger(editor: Editor | null) {
    const current = latest.current;
    const trigger = editor && shortcutAtSelection(editor, current.scene);
    const value = trigger && { symbol: trigger.symbol, keyword: trigger.keyword };
    current.onShortcutQuery?.(value);
    current.onMentionQuery?.(value?.symbol === "@" ? value.keyword : null);
  }
  const lastPublished = useRef(value);
  const editor = useEditor({
    immediatelyRender: true,
    shouldRerenderOnTransaction: false,
    extensions: [
      ShortcutNode,
      PastedTextNode,
      StarterKit.configure({
        ...(scene !== "work" ? {
          bold: false, italic: false, heading: false, code: false, codeBlock: false,
          blockquote: false, orderedList: false, bulletList: false, listItem: false,
          strike: false, horizontalRule: false,
        } as const : {}),
        hardBreak: false,
        underline: false,
        link: scene === "work" ? { openOnClick: false, autolink: false } : false,
      }),
      // Backslash breaks remain distinct even on consecutive otherwise empty lines.
      HardBreak.extend({ renderMarkdown: () => "\\\n" }),
      TableKit.configure({ table: { resizable: false } }),
      Markdown.configure({ markedOptions: { gfm: true, breaks: true } }),
      Placeholder.configure({
        placeholder: () => latest.current.placeholder,
        showOnlyWhenEditable: false,
      }),
      Extension.create({
        name: "composerEditing",
        priority: 1000,
        addKeyboardShortcuts() {
          return {
            "Shift-Enter": () => insertComposerNewline(this.editor),
          };
        },
        addProseMirrorPlugins() {
          const editor = this.editor;
          return [
            new Plugin({
              filterTransaction(transaction, state) {
                if (
                  !transaction.docChanged ||
                  transaction.getMeta("composerExternal")
                )
                  return true;
                const next = serializeComposer(editor, transaction.doc, latest.current.scene);
                return fitsComposer(next, latest.current.maxLength) ||
                  next.length < serializeComposer(editor, state.doc, latest.current.scene).length;
              },
            }),
          ];
        },
      }),
    ],
    content: scene === "work" ? value : chatComposerDocument(value, scene === "message-edit"),
    contentType: scene === "work" ? "markdown" : "json",
    editable: !disabled,
    editorProps: {
      attributes: {
        id: scene === "work" ? "prompt" : scene === "chat" ? "chat-prompt" : "message-edit-prompt",
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": placeholder,
        "data-testid": scene === "work" ? "composer-markdown-editor" : scene === "chat" ? "chat-input" : "message-edit-input",
        class: scene === "work"
          ? "workspace-markdown-editor max-h-60 min-h-[52px] w-full overflow-y-auto outline-none"
          : scene === "chat"
            ? "workspace-markdown-editor chat-editor min-h-[26px] max-h-[180px] w-full overflow-y-auto outline-none"
            : "min-h-[48px] max-h-[320px] w-full overflow-y-auto wrap-anywhere whitespace-pre-wrap text-[13.5px] leading-relaxed text-foreground outline-none",
      },
      handleDOMEvents: {
        keydown(view, event) {
          // Skip all editor keymaps while leaving native IME confirmation free
          // to proceed. handleDOMEvents does not implicitly preventDefault.
          return view.composing || event.isComposing || event.keyCode === 229;
        },
      },
      handleKeyDown(_view, event) {
        latest.current.onKeyDown(event);
        return event.defaultPrevented;
      },
      handlePaste(_view, event) {
        const scene = latest.current.scene;
        const clipboardFiles = Array.from(event.clipboardData?.files ?? []);
        const files = scene === "chat" ? clipboardFiles.filter(file => file.type.startsWith("image/")) : clipboardFiles;
        if (files.length && latest.current.scene !== "message-edit") {
          event.preventDefault();
          latest.current.onPasteFiles(files);
          return true;
        }
        const text = event.clipboardData?.getData("text/plain");
        if (!text) return false;
        event.preventDefault();
        if (editor) setPasteTruncated(pasteComposer(editor, text, latest.current.scene, latest.current.maxLength));
        return true;
      },
    },
    onUpdate({ editor }) {
      setPasteTruncated(false);
      const next = editor.isEmpty ? "" : latest.current.scene === "work" ? editor.getMarkdown() : chatComposerText(editor.state.doc);
      lastPublished.current = next;
      latest.current.onChange(next);
      publishTrigger(editor);
    },
    onSelectionUpdate({ editor }) {
      publishTrigger(editor);
    },
  });

  useImperativeHandle(
    editorRef,
    () => ({
      focus: (options) =>
        editor.commands.focus(options?.atEnd ? "end" : undefined, {
          scrollIntoView: !options?.preventScroll,
        }),
      replaceMarkdown(markdown) {
        replaceDraft(editor, markdown, latest.current.scene);
        const next = editor.isEmpty ? "" : latest.current.scene === "work" ? editor.getMarkdown() : chatComposerText(editor.state.doc);
        lastPublished.current = next;
        latest.current.onChange(next);
        publishTrigger(null);
        editor.commands.focus();
      },
      chooseShortcut(expected, choice) {
        if (editor.isDestroyed) return false;
        const range = shortcutAtSelection(editor, latest.current.scene);
        if (!range || range.symbol !== expected.symbol || range.keyword !== expected.keyword) return false;
        const transaction = editor.chain().focus().deleteRange({ from: range.from, to: range.to });
        if (choice) {
          let duplicate: { from: number; to: number } | undefined;
          editor.state.doc.descendants((node, position) => {
            if (node.type.name === "composerShortcut" && node.attrs.kind === choice.kind && node.attrs.id === choice.id)
              duplicate = { from: position, to: position + node.nodeSize };
          });
          if (duplicate) {
            const position = duplicate.from >= range.to ? duplicate.to - (range.to - range.from) : duplicate.to;
            return transaction.setTextSelection(position).run();
          }
          transaction.insertContentAt(range.from, [
            { type: "composerShortcut", attrs: choice },
            { type: "text", text: " " },
          ]);
        }
        return transaction.run();
      },
      resolveShortcut(id, choice) {
        if (editor.isDestroyed) return;
        const transaction = editor.state.tr.setMeta("addToHistory", false);
        editor.state.doc.descendants((node, position) => {
          if (node.type.name === "composerShortcut" && node.attrs.kind === "unresolved-conversation" && node.attrs.id === id)
            transaction.setNodeMarkup(position, undefined, choice);
        });
        if (transaction.docChanged) editor.view.dispatch(transaction);
      },
      insertMention(path) {
        const range = shortcutAtSelection(editor, latest.current.scene);
        if (range?.symbol !== "@") return;
        editor
          .chain()
          .focus()
          .insertContentAt(range, { type: "text", text: `@${path} ` })
          .run();
      },
    }),
    [editor],
  );

  useLayoutEffect(() => {
    if (value === lastPublished.current) return;
    setPasteTruncated(false);
    replaceDraft(editor, value, latest.current.scene);
    lastPublished.current = value;
    publishTrigger(null);
  }, [editor, value, refreshKey]);

  useLayoutEffect(() => {
    editor.setEditable(!disabled, false);
    editor.setOptions({
      editorProps: {
        attributes: {
          ...editor.options.editorProps.attributes,
          "aria-label": placeholder,
        },
      },
    });
  }, [editor, disabled, placeholder]);

  return (
    <div className="relative">
      <ShortcutSourceNavigation.Provider value={onOpenConversation}>
        <EditorContent editor={editor} style={{ opacity: pendingPlaceholder ? 0 : undefined }} />
      </ShortcutSourceNavigation.Provider>
      {pasteTruncated && <p role="status" className="text-xs text-muted">{t("message.pasteTruncated")}</p>}
      {pendingPlaceholder && (
        <div
          className="pointer-events-none absolute inset-0 text-muted"
          aria-hidden="true"
          data-testid="composer-sending-placeholder"
        >
          {placeholder}
        </div>
      )}
    </div>
  );
}
