import type { ReactNode } from "react";

export type AssistantMessageProps = {
  children: ReactNode;
};

/** Shared assistant-message shell. Interactive tool, approval, worker, and
 * streaming children remain owned by AssistantTurn. */
export function AssistantMessage({ children }: AssistantMessageProps) {
  return (
    <article className="conversation-assistant-message group flex w-full min-w-0 flex-col self-stretch">
      {children}
    </article>
  );
}
