import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { AttachmentPreviewTarget } from "../chat/attachment-preview";
import type { SessionView } from "../../shared/workspace";
import {
  conversationFileTargets,
  referencedAttachment,
} from "./conversation-files";

type ConversationFiles = {
  targets: readonly AttachmentPreviewTarget[];
  open(target: AttachmentPreviewTarget): void;
  attachmentsOnly?: boolean;
};
const Files = createContext<ConversationFiles | null>(null);
export const ConversationFilesProvider = Files.Provider;
export function useConversationFiles() {
  return useContext(Files);
}

export function useChatFilePanel(session: SessionView | null, scope: string) {
  const [selection, setSelection] = useState<{
    scope: string;
    target: AttachmentPreviewTarget;
  } | null>(null);
  const targets = useMemo(() => conversationFileTargets(session), [session]);
  const open = useCallback(
    (target: AttachmentPreviewTarget) => setSelection({ scope, target }),
    [scope],
  );
  const close = useCallback(() => setSelection(null), []);
  return useMemo(
    () => ({
      targets,
      attachmentsOnly: true,
      target: selection?.scope === scope ? selection.target : null,
      open,
      close,
    }),
    [targets, selection, scope, open, close],
  );
}

export function AttachmentReference({
  reference,
  children,
  className,
}: {
  reference: string;
  children: ReactNode;
  className: string;
}) {
  const files = useConversationFiles();
  const target = files?.attachmentsOnly
    ? referencedAttachment(reference, files.targets)
    : null;
  return target ? (
    <button
      type="button"
      className={`${className} markdown-file-reference`}
      title={target.attachment.name}
      onClick={() => files!.open(target)}
    >
      {children}
    </button>
  ) : (
    <code className={className}>{children}</code>
  );
}
