import { memo, useMemo, useState, type MouseEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { stripGeneratedImageMarkdown } from "../../shared/generated-image";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { useConversationFiles } from "../files/ConversationFiles";
import { FileContextMenu } from "../tree/FileContextMenu";
import { desktopApi } from "../desktop-api";
import {
  projectFileReferencesQueryOptions,
  type ProjectFileReads,
} from "../tree/queries";
import {
  workspaceRelativeFilePath,
  type ProjectFileResource,
} from "../../shared/review";
import { normalizeWrappedUrls } from "./markdown-text";
import {
  plainFileReferences,
  remarkWorkspaceFiles,
} from "./plain-file-references";
import { fileReferencePlan } from "./file-reference-plan";
import { validConversationReferenceRanges, type ConversationReferenceRanges } from "../../shared/composer-shortcuts";
import { conversationReferenceMarkdown } from "./markdown-conversation-references";
import {
  MarkdownPresentationContext,
  markdownComponents,
  workspaceFileReference,
} from "./markdown-elements";
const noDeliveredPaths: readonly string[] = [];

const fileReferenceReads: ProjectFileReads = {
  review: (command) => desktopApi().review(command),
};

// memo：历史消息的 text 在流式 chunk / 每秒计时 tick 的重渲染中不变
// （字符串按值比较），跳过 remark 全量重新 parse——这是长对话滚动卡顿
// 的主要来源。
export const Markdown = memo(function Markdown({
  text,
  onAccent = false,
  className = "",
  onOpenHttpUrl,
  onOpenFile,
  onOpenConversation,
  fileReferenceResource = null,
  deliveredPaths = noDeliveredPaths,
  referenceRanges,
}: {
  text: string;
  /** 用户气泡是深灰底黑字：链接必须用黑字下划线，否则黑字配深灰底不可见。 */
  onAccent?: boolean;
  className?: string;
  onOpenHttpUrl?: (url: string) => void;
  onOpenFile?: (path: string) => void;
  onOpenConversation?: (feedId: string) => void;
  fileReferenceResource?: ProjectFileResource | null;
  deliveredPaths?: readonly string[];
  referenceRanges?: ConversationReferenceRanges;
}) {
  const conversationFiles = useConversationFiles();
  const [fileMenu, setFileMenu] = useState<{
    x: number;
    y: number;
    path: string;
    sessionId: string;
    cwd: string;
  } | null>(null);
  const showFileMenu = (event: MouseEvent, path: string) => {
    if (!fileReferenceResource?.sessionId) return;
    event.preventDefault();
    event.stopPropagation();
    setFileMenu({
      x: event.clientX,
      y: event.clientY,
      path,
      sessionId: fileReferenceResource.sessionId,
      cwd: fileReferenceResource.cwd,
    });
  };
  const revealFile = async () => {
    if (!fileMenu) return;
    try {
      await desktopApi().review({
        action: "revealFile",
        sessionId: fileMenu.sessionId,
        path: fileMenu.path,
      });
    } catch {
      // 打不开就算了，不向界面提示错误。
    }
  };
  const thinking = className.split(/\s+/).includes("thinking-prose");
  const references = useMemo(() => {
    const ranges = referenceRanges && validConversationReferenceRanges(text, referenceRanges);
    return ranges ? conversationReferenceMarkdown(text, ranges) : undefined;
  }, [text, referenceRanges]);
  const visible = normalizeWrappedUrls(stripGeneratedImageMarkdown(references?.markdown ?? text));
  const referencePlan = useMemo(
    () =>
      fileReferencePlan(
        onOpenFile && fileReferenceResource?.hasWorkspace
          ? markdownFileReferences(visible)
          : [],
        deliveredPaths,
        (reference) => {
          const path = workspaceFileReference(reference);
          return path
            ? workspaceRelativeFilePath(
                path,
                fileReferenceResource?.cwd ?? null,
              )
            : null;
        },
      ),
    [deliveredPaths, fileReferenceResource, onOpenFile, visible],
  );
  const fileReferencesQuery = useQuery(
    projectFileReferencesQueryOptions(
      fileReferenceReads,
      fileReferenceResource,
      referencePlan.candidates,
    ),
  );
  const availableFilePaths = useMemo(
    () =>
      new Set(
        fileReferenceResource?.hasWorkspace
          ? (fileReferencesQuery.data ?? [])
          : [],
      ),
    [fileReferenceResource?.hasWorkspace, fileReferencesQuery.data],
  );
  const resolveReference = (value: string) =>
    referencePlan.resolve(value, availableFilePaths);
  const fileMenuIsCurrent =
    fileMenu &&
    !!visible.trim() &&
    fileReferenceResource?.hasWorkspace &&
    fileMenu.sessionId === fileReferenceResource.sessionId &&
    fileMenu.cwd === fileReferenceResource.cwd &&
    availableFilePaths.has(fileMenu.path);
  // Discard the old target during a resource switch, including a later return.
  if (fileMenu && !fileMenuIsCurrent) setFileMenu(null);
  if (!visible.trim()) return null;
  return (
    <div
      className={`markdown-content ${onAccent ? "markdown-content-accent" : ""} ${className}`.trim()}
    >
      <MarkdownPresentationContext.Provider
        value={{
          onAccent,
          thinking,
          onOpenHttpUrl,
          onOpenFile,
          onOpenConversation,
          resolveReference,
          availableFilePaths,
          showFileMenu,
          conversationFiles,
        }}
      >
        <ReactMarkdown
          remarkPlugins={[
            remarkGfm,
            [
              remarkWorkspaceFiles,
              {
                canOpen: (value: string) =>
                  !!onOpenFile && !!resolveReference(value),
              },
            ],
            ...(references ? [references.plugin] : []),
          ]}
          skipHtml
          components={markdownComponents}
        >
          {visible}
        </ReactMarkdown>
      </MarkdownPresentationContext.Provider>
      {fileMenu && fileMenuIsCurrent && (
        <FileContextMenu
          menu={fileMenu}
          sessionId={fileMenu.sessionId}
          onClose={() => setFileMenu(null)}
          onReveal={() => void revealFile()}
        />
      )}
    </div>
  );
});

function markdownFileReferences(markdown: string): string[] {
  const lines = markdown.split(/\r?\n/);
  let fence: { marker: "`" | "~"; length: number } | null = null;
  const prose: string[] = [];
  for (const line of lines) {
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (!fence && fenceMatch) {
      fence = {
        marker: fenceMatch[0] as "`" | "~",
        length: fenceMatch.length,
      };
      continue;
    }
    if (fence) {
      const close = new RegExp(`^ {0,3}${fence.marker}{${fence.length},}\\s*$`);
      if (close.test(line)) fence = null;
      continue;
    }
    prose.push(line);
  }
  const source = prose.join("\n");
  const references: string[] = [];
  for (const match of source.matchAll(/`([^`\n]+)`/g)) {
    if (match[1]) references.push(match[1]);
  }
  for (const match of source.matchAll(
    /\]\(\s*(<[^>]+>|[^)\s]+)(?:\s+[^)]*)?\s*\)/g,
  )) {
    const destination = match[1];
    if (destination)
      references.push(
        destination.startsWith("<") && destination.endsWith(">")
          ? destination.slice(1, -1)
          : destination,
      );
  }
  for (const fragment of source.split(/[|\n]/)) {
    for (const reference of plainFileReferences(fragment))
      references.push(reference.value);
  }
  return references;
}
