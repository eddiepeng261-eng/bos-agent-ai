import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import go from "highlight.js/lib/languages/go";
import graphql from "highlight.js/lib/languages/graphql";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import plaintext from "highlight.js/lib/languages/plaintext";
import python from "highlight.js/lib/languages/python";
import ruby from "highlight.js/lib/languages/ruby";
import rust from "highlight.js/lib/languages/rust";
import shell from "highlight.js/lib/languages/shell";
import sql from "highlight.js/lib/languages/sql";
import swift from "highlight.js/lib/languages/swift";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import { ConversationIcon } from "./ConversationIcon";

// JavaScript and TypeScript embed GraphQL. YAML embeds Ruby in ERB blocks.
const EAGER_LANGUAGES = {
  bash, c, cpp, css, diff, go, graphql, java, javascript, json, markdown,
  plaintext, python, ruby, rust, shell, sql, swift, typescript, xml, yaml,
} as const;

const eagerHighlighter = hljs.newInstance();
for (const [name, definition] of Object.entries(EAGER_LANGUAGES)) {
  eagerHighlighter.registerLanguage(name, definition);
}

/** Cube uses a small set of type glyphs, not one branded icon per language. */
export function codeBlockTypeIcon(
  language?: string,
): "code" | "curly-brackets" | "terminal-line" {
  const normalized = language?.toLowerCase();
  if (
    ["json", "jsonc", "json5", "yaml", "yml", "toml"].includes(normalized ?? "")
  )
    return "curly-brackets";
  if (
    [
      "bash",
      "sh",
      "shell",
      "zsh",
      "fish",
      "powershell",
      "pwsh",
      "console",
      "shellsession",
    ].includes(normalized ?? "")
  )
    return "terminal-line";
  return "code";
}

export function CodeBlock({
  code: rawCode,
  language,
  onAccent = false,
  surface = "reply",
  showHeader = true,
  copyText,
  tone = "neutral",
  footer,
  headerActions,
  contentId,
}: {
  code: string;
  language?: string;
  onAccent?: boolean;
  surface?: "reply" | "thinking" | "tool";
  showHeader?: boolean;
  copyText?: string;
  tone?: "neutral" | "error";
  footer?: ReactNode;
  headerActions?: ReactNode;
  contentId?: string;
}) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<string | null>(null);
  const [completeHighlighter, setCompleteHighlighter] = useState<typeof hljs | null>(null);
  const needsCompleteHighlighter = !language || !eagerHighlighter.getLanguage(language);
  const highlighter = needsCompleteHighlighter ? completeHighlighter : eagerHighlighter;
  useEffect(() => {
    if (!needsCompleteHighlighter || completeHighlighter) return;
    let active = true;
    void import("highlight.js/lib/common").then(
      ({ default: loaded }) => {
        if (active) setCompleteHighlighter(loaded);
      },
      () => undefined, // Keep the escaped source visible if the chunk fails to load.
    );
    return () => {
      active = false;
    };
  }, [needsCompleteHighlighter, completeHighlighter]);
  const preRef = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (!status) return;
    const timer = window.setTimeout(() => setStatus(null), 2000);
    return () => window.clearTimeout(timer);
  }, [status]);
  // React rewrites innerHTML when this prop object changes, even if the HTML
  // string is identical. Preserve it while the code and language are unchanged.
  const html = useMemo(
    () => highlightCode(highlighter, rawCode, language),
    [highlighter, rawCode, language],
  );
  const highlightedCode = useMemo(() => ({ __html: html }), [html]);
  const copyLabel = status ? t(`markdown.${status}`) : t(surface === "tool" ? "markdown.copyOutput" : "markdown.copyCode");
  return (
    <div
      className={`markdown-code-block markdown-code-block-dark ${
        onAccent ? "markdown-code-block-accent" : "markdown-code-block-muted"
      }`}
      data-tone={tone}
      data-surface={surface}
      data-language={language ?? "auto"}
    >
      {showHeader && (
        <div className="markdown-code-head">
          <ConversationIcon name={codeBlockTypeIcon(language)} />
          <span className="markdown-code-language">{language ?? "code"}</span>
          {headerActions}
          <button
            type="button"
            className="markdown-code-copy"
            aria-label={copyLabel}
            title={copyLabel}
            onClick={async () => {
              const text = copyText ?? rawCode;
              try {
                await navigator.clipboard.writeText(text);
                setStatus("copied");
              } catch {
                setStatus("copyFailed");
              }
            }}
          >
            <ConversationIcon name={status === "copied" ? "check" : "copy"} />
            <span className="sr-only" role="status">
              {status ? copyLabel : ""}
            </span>
          </button>
        </div>
      )}
      <pre id={contentId} ref={preRef} className="markdown-code-pre" tabIndex={0}>
        <code
          className="markdown-code-highlight"
          dangerouslySetInnerHTML={highlightedCode}
        />
      </pre>
      {footer}
    </div>
  );
}

/** Unknown or incomplete tool output stays neutral rather than guessing a language. */
export function toolOutputLanguage(text: string): "json" | "plaintext" {
  if (!/^\s*[\[{]/.test(text)) return "plaintext";
  try {
    JSON.parse(text);
    return "json";
  } catch {
    return "plaintext";
  }
}
function highlightCode(highlighter: typeof hljs | null, code: string, language?: string): string {
  if (!highlighter) return escapeHtml(code);
  try {
    if (language && highlighter.getLanguage(language)) {
      return highlighter.highlight(code, { language, ignoreIllegals: true }).value;
    }
    return language ? escapeHtml(code) : highlighter.highlightAuto(code).value;
  } catch {
    return escapeHtml(code);
  }
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}
