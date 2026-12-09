import {
  createContext,
  isValidElement,
  useContext,
  type ReactNode,
  type MouseEvent,
} from "react";
import type { Components } from "react-markdown";
import { useTranslation } from "react-i18next";
import { CodeBlock as SharedCodeBlock } from "./CodeBlock";
export { codeBlockTypeIcon } from "./CodeBlock";
import {
  AttachmentReference,
  useConversationFiles,
} from "../files/ConversationFiles";
import { referencedAttachment } from "../files/conversation-files";
import { desktopApi } from "../desktop-api";
import { isHttpUrl } from "./markdown-text";

const MarkdownLinkContext = createContext(false);
export const MarkdownPresentationContext = createContext<{
  onAccent: boolean;
  thinking: boolean;
  onOpenHttpUrl?: (url: string) => void;
  onOpenFile?: (path: string) => void;
  onOpenConversation?: (feedId: string) => void;
  resolveReference: (value: string) => string | null;
  availableFilePaths: ReadonlySet<string>;
  showFileMenu: (event: MouseEvent, path: string) => void;
  conversationFiles: ReturnType<typeof useConversationFiles>;
}>({
  onAccent: false,
  thinking: false,
  resolveReference: () => null,
  availableFilePaths: new Set(),
  showFileMenu: () => {},
  conversationFiles: null,
});

// Element component types must survive token and parent updates. Current link
// targets and presentation flow through context without remounting the DOM.
export const markdownComponents: Components = {
  span: function MarkdownSpan({ node, children, ...props }) {
    const { onOpenConversation } = useContext(MarkdownPresentationContext);
    const feedId = node?.properties.dataConversationFeed ?? node?.properties["data-conversation-feed"];
    if (typeof feedId !== "string" || !onOpenConversation)
      return <span {...props}>{children}</span>;
    return (
      <span className="conversation-reference conversation-reference-link" role="link" tabIndex={0}
        onClick={() => onOpenConversation(feedId)}
        onKeyDown={event => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          event.stopPropagation();
          onOpenConversation(feedId);
        }}>{children}</span>
    );
  },
  a: function MarkdownLink({ href, children }) {
    const {
      onAccent,
      onOpenHttpUrl,
      onOpenFile,
      resolveReference,
      availableFilePaths,
      showFileMenu,
      conversationFiles,
    } = useContext(MarkdownPresentationContext);
    const { t } = useTranslation();
    const filePath = href ? workspaceFileReference(href) : null;
    const relativePath = href ? resolveReference(href) : null;
    if (filePath) {
      const attachment = conversationFiles?.attachmentsOnly
        ? referencedAttachment(filePath, conversationFiles.targets)
        : null;
      if (attachment)
        return (
          <MarkdownLinkContext.Provider value>
            <button
              type="button"
              className="link markdown-file-reference"
              onClick={() => conversationFiles!.open(attachment)}
            >
              {children}
            </button>
          </MarkdownLinkContext.Provider>
        );
      if (!relativePath || !availableFilePaths.has(relativePath) || !onOpenFile)
        return (
          <MarkdownLinkContext.Provider value>
            <span>{children}</span>
          </MarkdownLinkContext.Provider>
        );
      return (
        <MarkdownLinkContext.Provider value>
          <button
            type="button"
            className="link markdown-file-reference"
            onClick={() => onOpenFile(relativePath)}
            onContextMenu={(event) => showFileMenu(event, relativePath)}
            title={t("markdown.openWorkspaceFile", { path: relativePath })}
          >
            {children}
          </button>
        </MarkdownLinkContext.Provider>
      );
    }
    return (
      <MarkdownLinkContext.Provider value>
        <a
          href={href}
          target="_blank"
          rel="noreferrer noopener"
          className={`${
            onAccent
              ? "font-medium underline decoration-black/40 underline-offset-2 hover:decoration-black/60"
              : "font-medium text-link hover:underline"
          } ${href && isHttpUrl(href) ? "cursor-pointer" : "cursor-not-allowed"}`}
          onClick={(event) => {
            event.preventDefault();
            // 相对路径或 @提及 不是可打开的链接：忽略点击，不向 IPC 透传非法 URL。
            if (!href || !isHttpUrl(href)) return;
            if (onOpenHttpUrl) {
              onOpenHttpUrl(href);
              return;
            }
            void desktopApi()
              .openExternal(href)
              .catch(() => {});
          }}
        >
          {children}
        </a>
      </MarkdownLinkContext.Provider>
    );
  },
  img: function MarkdownImage({ alt }) {
    const { t } = useTranslation();
    return (
      <span>
        {t("markdown.imageFallback", {
          alt: alt || t("markdown.imageNoAlt"),
        })}
      </span>
    );
  },
  pre: function MarkdownPre({ children }) {
    const { onAccent, thinking } = useContext(MarkdownPresentationContext);
    return (
      <CodeBlock onAccent={onAccent} surface={thinking ? "thinking" : "reply"}>
        {children}
      </CodeBlock>
    );
  },
  p: ({ children }) => <p className="markdown-paragraph">{children}</p>,
  h1: ({ children }) => (
    <h1 className="markdown-heading markdown-h1">{children}</h1>
  ),
  h2: ({ children }) => (
    <h2 className="markdown-heading markdown-h2">{children}</h2>
  ),
  h3: ({ children }) => (
    <h3 className="markdown-heading markdown-h3">{children}</h3>
  ),
  h4: ({ children }) => (
    <h4 className="markdown-heading markdown-h4">{children}</h4>
  ),
  h5: ({ children }) => (
    <h5 className="markdown-heading markdown-h5">{children}</h5>
  ),
  h6: ({ children }) => (
    <h6 className="markdown-heading markdown-h6">{children}</h6>
  ),
  ul: ({ children }) => (
    <ul className="markdown-list markdown-list-ul">{children}</ul>
  ),
  ol: ({ children, start }) => (
    <ol start={start} className="markdown-list markdown-list-ol">
      {children}
    </ol>
  ),
  li: ({ children }) => <li className="markdown-list-item">{children}</li>,
  input: function MarkdownCheckbox({ checked }) {
    const { t } = useTranslation();
    return (
      <input
        type="checkbox"
        checked={Boolean(checked)}
        readOnly
        className="markdown-task-list"
        aria-label={t("markdown.taskListAria")}
      />
    );
  },
  blockquote: function MarkdownBlockquote({ children }) {
    const { onAccent } = useContext(MarkdownPresentationContext);
    return (
      <blockquote
        className={`markdown-blockquote ${
          onAccent ? "markdown-blockquote-accent" : "markdown-blockquote-muted"
        }`}
      >
        {children}
      </blockquote>
    );
  },
  hr: () => <hr className="markdown-rule" />,
  strong: ({ children }) => (
    <strong className="markdown-strong">{children}</strong>
  ),
  table: function MarkdownTable({ children }) {
    const { t } = useTranslation();
    return (
      <div
        className="markdown-table-wrap"
        role="region"
        tabIndex={0}
        aria-label={t("markdown.tableAria")}
      >
        <table className="markdown-table">{children}</table>
      </div>
    );
  },
  thead: ({ children }) => (
    <thead className="markdown-table-head">{children}</thead>
  ),
  tbody: ({ children }) => (
    <tbody className="markdown-table-body">{children}</tbody>
  ),
  tr: ({ children }) => <tr className="markdown-table-row">{children}</tr>,
  th: function MarkdownTableHeader({ children, style }) {
    const { onAccent } = useContext(MarkdownPresentationContext);
    return (
      <th
        className={`markdown-table-cell markdown-table-header ${onAccent ? "markdown-table-accent" : ""}`}
        style={style}
      >
        {children}
      </th>
    );
  },
  td: function MarkdownTableCell({ children, style }) {
    const { onAccent } = useContext(MarkdownPresentationContext);
    return (
      <td
        className={`markdown-table-cell ${onAccent ? "markdown-table-accent" : ""}`}
        style={style}
      >
        {children}
      </td>
    );
  },
  code: function MarkdownCodeElement({ className, children }) {
    const { onAccent, onOpenFile, resolveReference, showFileMenu } = useContext(
      MarkdownPresentationContext,
    );
    return (
      <MarkdownCode
        className={className}
        onAccent={onAccent}
        onOpenFile={onOpenFile}
        resolveReference={resolveReference}
        onFileContextMenu={showFileMenu}
      >
        {children}
      </MarkdownCode>
    );
  },
};

function MarkdownCode({
  className,
  onAccent,
  onOpenFile,
  resolveReference,
  onFileContextMenu,
  children,
}: {
  className?: string;
  onAccent: boolean;
  onOpenFile?: (path: string) => void;
  resolveReference: (value: string) => string | null;
  onFileContextMenu: (event: MouseEvent, path: string) => void;
  children: ReactNode;
}) {
  const insideLink = useContext(MarkdownLinkContext);
  const { t } = useTranslation();
  if (className?.includes("language-"))
    return (
      <code className="markdown-code-inline markdown-code-fenced">
        {children}
      </code>
    );
  const relativePath =
    !insideLink && onOpenFile ? resolveReference(readCodeText(children)) : null;
  const codeClass = `markdown-code-inline ${
    onAccent ? "markdown-code-inline-accent" : "markdown-code-inline-muted"
  }`;
  if (relativePath)
    return (
      <button
        type="button"
        className="link markdown-file-reference"
        aria-label={t("markdown.openWorkspaceFile", { path: relativePath })}
        title={t("markdown.openWorkspaceFile", { path: relativePath })}
        onClick={() => onOpenFile?.(relativePath)}
        onContextMenu={(event) => onFileContextMenu(event, relativePath)}
      >
        {children}
      </button>
    );
  return insideLink ? (
    <code className={codeClass}>{children}</code>
  ) : (
    <AttachmentReference
      reference={readCodeText(children)}
      className={codeClass}
    >
      {children}
    </AttachmentReference>
  );
}
function CodeBlock({
  children,
  onAccent,
  surface,
}: {
  children?: ReactNode;
  onAccent: boolean;
  surface: "reply" | "thinking";
}) {
  const className = isValidElement<{ className?: string }>(children)
    ? (children.props.className ?? "")
    : "";
  const language = /language-([^\s]+)/.exec(className)?.[1];
  return (
    <SharedCodeBlock
      code={readCodeText(children)}
      language={language}
      onAccent={onAccent}
      surface={surface}
    />
  );
}

export function workspaceFileReference(value: string): string | null {
  let reference: string;
  try {
    const trimmed = value.trim();
    if (/^file:/i.test(trimmed)) {
      const url = new URL(trimmed);
      if (url.host && url.host.toLowerCase() !== "localhost") return null;
      reference = url.pathname;
    } else {
      reference = trimmed;
    }
    reference = decodeURIComponent(reference);
  } catch {
    return null;
  }
  if (!reference || /^(?:https?:|mailto:|tel:|#|\/\/)/i.test(reference))
    return null;
  if (
    /^[a-z][a-z\d+.-]*:/i.test(reference) &&
    !/^file:/i.test(value) &&
    !/^[a-z]:[\\/]/i.test(reference)
  )
    return null;
  const path = reference
    .replace(/[?#].*$/, "")
    .replace(/:\d+(?::\d+)?$/, "")
    .replaceAll("\\", "/");
  if (!path || path.endsWith("/")) return null;
  const absolute = path.startsWith("/") || /^[a-z]:\//i.test(path);
  const normalizedPath = path.replace(/^\/([a-z]:\/)/i, "$1");
  const segments = normalizedPath
    .replace(/^\.\//, "")
    .split("/")
    .filter(Boolean);
  if (segments.some((segment) => segment === "." || segment === ".."))
    return null;
  if (!/\.[a-z\d][a-z\d._+-]*$/i.test(segments.at(-1) ?? "")) return null;
  const normalized = segments.join("/");
  return absolute && !/^[a-z]:\//i.test(normalized)
    ? `/${normalized}`
    : normalized;
}

function readCodeText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(readCodeText).join("");
  if (isValidElement<{ children?: ReactNode }>(node))
    return readCodeText(node.props.children);
  return "";
}
