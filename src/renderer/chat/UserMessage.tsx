import type { ReactNode } from "react";
import type { FileAttachment } from "../../shared/attachments";

export type UserMessageProps = {
  children: ReactNode;
  attachments?: FileAttachment[];
  onPreview?: (attachment: FileAttachment) => void;
  onEdit?: (entryId: string) => void;
  entryId?: string;
};

/** Shared user-message shell. The children keep the existing markdown/editing
 * and attachment behavior at MessageView's compatibility boundary. */
export function UserMessage({ children }: UserMessageProps) {
  return (
    <article className="conversation-user-message group flex w-full min-w-0 flex-col items-end self-stretch">
      {children}
    </article>
  );
}
