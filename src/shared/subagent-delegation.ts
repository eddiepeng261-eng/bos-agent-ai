import { zhCN } from "./locales/zh-CN";
import { isWorkerId } from "./workers";

// This stored copy is content, shared across devices rather than retranslated
// by each reader. The prefix identifies this presentation without parsing roles.
export const subagentDelegationPrefix = `${zhCN.task.delegationTitle}\n\n${zhCN.task.delegationIdentity}\n\n`;
const objectiveLimit = 20_000;
// The full encoded message is capped at 100k characters. Reserve room for
// bounded IDs, title, role and agentName, including their '<'/'>' escaping.
const encodedObjectiveLimit = 90_000;
const truncatedNotice = "\n\n（任务内容已截断。）";
const requirementsHeading = `${zhCN.task.delegationRequirements}：\n`;
const ompAssignmentPrefix = "Complete assignment thoroughly:\n\n";
const encodedLength = (text: string) => JSON.stringify(text).replace(/[<>]/g, "\\u003c").length;

function delegationHeading(worker: string): string {
  const role = isWorkerId(worker) ? zhCN.workers[worker] : worker;
  return subagentDelegationPrefix + zhCN.task.delegationSource + "\n\n"
    + (role.trim() ? `${zhCN.task.delegationRole}：${role}\n\n` : "");
}

function taskTitleLine(title: string): string {
  return `${zhCN.task.delegationTask}：${title}\n\n`;
}

function titleCopiesAssignment(title: string, objective: string): boolean {
  if (title === objective.slice(0, 180)) return true;
  return objective.startsWith(ompAssignmentPrefix)
    && title === objective.slice(ompAssignmentPrefix.length, ompAssignmentPrefix.length + 180);
}

/** Earlier SDK records put the fallback title inside the saved display copy. */
export function subagentHistoryDelegationText(input: {title: string; objective: string; role: string}): string {
  if (!input.objective.startsWith(subagentDelegationPrefix)) return input.objective;
  const heading = delegationHeading(input.role);
  const withTitle = heading + taskTitleLine(input.title) + requirementsHeading;
  if (!input.objective.startsWith(withTitle)) return input.objective;
  const body = input.objective.slice(withTitle.length);
  return titleCopiesAssignment(input.title, body) ? heading + requirementsHeading + body : input.objective;
}

/** Format the display copy only; callers keep the execution objective intact. */
export function subagentDelegationDescription(input: {title: string; objective: string; role: string; titleIsFallback?: true}): {
  objective: string; objective_truncated?: boolean;
} {
  const showTitle = !input.titleIsFallback && !titleCopiesAssignment(input.title, input.objective);
  const heading = delegationHeading(input.role) + (showTitle ? taskTitleLine(input.title) : "") + requirementsHeading;
  const text = heading + input.objective;
  if (text.length <= objectiveLimit && encodedLength(text) <= encodedObjectiveLimit) return {objective: text};
  let low = 0, high = Math.max(0, Math.min(input.objective.length, objectiveLimit - heading.length - truncatedNotice.length));
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (encodedLength(heading + input.objective.slice(0, middle) + truncatedNotice) <= encodedObjectiveLimit) low = middle;
    else high = middle - 1;
  }
  let body = input.objective.slice(0, low);
  // Do not cut an astral character between its UTF-16 surrogates.
  if (/[\uD800-\uDBFF]$/.test(body)) body = body.slice(0, -1);
  return {objective: heading + body + truncatedNotice, objective_truncated: true};
}
