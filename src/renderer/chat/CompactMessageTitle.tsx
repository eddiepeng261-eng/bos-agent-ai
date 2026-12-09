import { marked } from "marked";
import { normalizeWrappedUrls } from "./markdown-text";

type MarkdownToken = ReturnType<typeof marked.lexer>[number];

function extractMarkdownText(tokens: MarkdownToken[]): string {
  return tokens
    .map((token) => {
      if (token.type === "space" || token.type === "br") return " ";
      if (token.type === "image") return token.text;
      // Lists keep their markers as literal title text, including empty items.
      if (token.type === "list") return ` ${token.raw} `;
      if ("tokens" in token && Array.isArray(token.tokens)) {
        return extractMarkdownText(token.tokens);
      }
      if ("text" in token && typeof token.text === "string") {
        return token.text;
      }
      return "";
    })
    .join("");
}

export function compactMessageTitleText(text: string): string {
  const extracted = extractMarkdownText(marked.lexer(normalizeWrappedUrls(text)));
  // Unsupported Markdown blocks must not erase a nonempty session name.
  const content = (extracted.trim() ? extracted : text).replace(/\s+/g, " ").trim();
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  if (
    !firstLine.startsWith("[") ||
    firstLine.includes("]") ||
    !content.startsWith("[")
  ) return content;

  try {
    const url = new URL(firstLine.slice(1));
    return url.protocol === "http:" || url.protocol === "https:"
      ? content.slice(1)
      : content;
  } catch {
    return content;
  }
}

export function CompactMessageTitle({
  text,
  className = "",
}: {
  text: string;
  className?: string;
}) {
  const content = compactMessageTitleText(text);

  return (
    <span className={`compact-message-title ${className}`.trim()} title={content}>
      {content}
    </span>
  );
}
