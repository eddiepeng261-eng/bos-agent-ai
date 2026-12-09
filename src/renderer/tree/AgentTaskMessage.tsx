import { useTranslation } from "react-i18next";
import { Markdown } from "../chat/Markdown";
import { subagentDelegationPrefix } from "../../shared/subagent-delegation";

/** SDK history is already formatted; never add identity or metadata twice. */
export function AgentTaskMessage({ text }: { text: string }) {
  const { t } = useTranslation();
  if (!text.trim()) return null;
  return (
    <article className="agent-task-message conversation-user-message flex w-full min-w-0 flex-col items-end">
      <section className={`agent-task-content conversation-user-content w-max max-w-[80%] wrap-anywhere${text.startsWith(subagentDelegationPrefix) ? " is-delegation" : ""}`} aria-label={t("task.delegationTitle")}>
        <Markdown text={text} />
      </section>
    </article>
  );
}
