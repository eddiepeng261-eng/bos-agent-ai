import { useEffect, useRef } from "react";
import { EditorState, Compartment } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { basicSetup } from "codemirror";
import { useTranslation } from "react-i18next";

export function CodeEditor({
  path,
  text,
  readOnly,
  onChange,
  onSave,
}: {
  path: string;
  text: string;
  readOnly: boolean;
  onChange: (text: string) => boolean | void;
  onSave: () => void;
}) {
  const { t } = useTranslation();
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const readOnlyConfig = useRef(new Compartment());
  const callbacks = useRef({ onChange, onSave });
  callbacks.current = { onChange, onSave };
  const initial = useRef({ text, readOnly });
  useEffect(() => {
    const language = new Compartment();
    const editor = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: initial.current.text,
        extensions: [
          basicSetup,
          EditorView.lineWrapping,
          language.of([]),
          readOnlyConfig.current.of([
            EditorState.readOnly.of(initial.current.readOnly),
            EditorView.editable.of(!initial.current.readOnly),
          ]),
          EditorView.theme({
            "&": {
              height: "100%",
              background: "transparent",
              color: "var(--foreground)",
            },
            ".cm-scroller": {
              overflow: "auto",
              fontFamily: "ui-monospace, monospace",
              fontSize: "12px",
            },
            ".cm-gutters": {
              background: "transparent",
              color: "var(--muted)",
              border: "none",
            },
            ".cm-content": { caretColor: "var(--foreground)" },
            ".cm-activeLine, .cm-activeLineGutter": {
              background:
                "color-mix(in srgb, var(--foreground) 5%, transparent)",
            },
          }),
          keymap.of([
            {
              key: "Mod-s",
              run: () => {
                callbacks.current.onSave();
                return true;
              },
            },
          ]),
          EditorState.transactionFilter.of((transaction) =>
            transaction.docChanged &&
            !updating.current &&
            callbacks.current.onChange(transaction.newDoc.toString()) === false
              ? []
              : transaction,
          ),
        ],
      }),
    });
    view.current = editor;
    let alive = true;
    const match = LanguageDescription.matchFilename(languages, path);
    void match
      ?.load()
      .then((extension) => {
        if (alive)
          editor.dispatch({ effects: language.reconfigure(extension) });
      })
      .catch(() => {});
    return () => {
      alive = false;
      view.current = null;
      editor.destroy();
    };
  }, [path]);
  const updating = useRef(false);
  useEffect(() => {
    const editor = view.current;
    if (!editor || editor.state.doc.toString() === text) return;
    updating.current = true;
    editor.dispatch({
      changes: { from: 0, to: editor.state.doc.length, insert: text },
    });
    updating.current = false;
  }, [text]);
  useEffect(() => {
    view.current?.dispatch({
      effects: readOnlyConfig.current.reconfigure([
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
      ]),
    });
  }, [readOnly]);
  return (
    <div
      ref={host}
      className="fw-editor"
      aria-label={t("fileWorkbench.editorAria", { path })}
    />
  );
}
