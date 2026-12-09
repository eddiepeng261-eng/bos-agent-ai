import { basename } from "node:path";
import type { ToolCard } from "../../shared/agent";
import type { LocalToolRiskResult } from "../../shared/permissions";
import { ompMutationDeletes } from "../../shared/omp-mutation-paths";
import { parseBash } from "./bash-syntax";

/** Only ordinary local cleanup can reuse the explicit folder execution consent.
 * Target ownership, canonical containment and protected roots are checked below. */
function projectCleanup(tool: ToolCard): boolean {
  if (ompMutationDeletes(tool.name, tool.args)) return true;
  if (tool.name !== "bash") return false;
  try {
    const parsed = parseBash(JSON.parse(tool.args).command);
    return Boolean(parsed && !parsed.uncertain && !parsed.redirects.length && parsed.commands.length &&
      parsed.commands.every(words => {
        const head = basename(words[0] ?? "");
        if (head === "chmod") return /^(?:[ugoa]*\+x)$/.test(words[1] ?? "") && words.length > 2;
        if (head !== "rm" && head !== "rmdir") return false;
        return words.length > 1 && words.slice(1).some(word => !word.startsWith("-")) &&
          words.slice(1).every(word => word === "--" ||
            (word.startsWith("-") ? /^-[fridvIR]+$/.test(word) : !/[$`*?{}[\]]/.test(word)));
      }));
  } catch { return false; }
}

export async function decideWorkspaceTool(options: {
  sessionId: string;
  tool: ToolCard;
  classification: LocalToolRiskResult;
  cwd: string;
  lifecycle?: {
    hasEnforcedSandbox?: (id: string) => boolean;
    hasSandboxedEvalBoundary?: (id: string) => boolean;
    hasBoundedExecution?: (id: string) => boolean;
  } | null;
  trusted(): Promise<boolean>;
  target(): Promise<boolean>;
}): Promise<LocalToolRiskResult> {
  const { sessionId, tool, classification, cwd, lifecycle } = options;
  const sandbox = lifecycle?.hasEnforcedSandbox?.(sessionId) === true ||
    lifecycle?.hasSandboxedEvalBoundary?.(sessionId) === true ||
    lifecycle?.hasBoundedExecution?.(sessionId) === true;
  // The network profile is written once at process launch, so approving a
  // command never adds a port. Carry that fact to the card instead of asking
  // for consent to an operation the running process cannot perform.
  const result: LocalToolRiskResult = {
    ...classification,
    workspacePath: cwd,
    ...(sandbox && classification.reasonCode === "network"
      ? { sandboxedNetwork: true }
      : {}),
  };
  if (classification.risk === "critical" && sandbox && projectCleanup(tool) &&
      await options.trusted() && await options.target())
    return { risk: "ordinary-mutation", rememberable: true, workspacePath: cwd, reason: "trusted project cleanup" };
  if (classification.risk === "critical" || classification.risk === "sensitive" ||
      classification.reasonCode === "analysis-unavailable") return result;
  if (!(await options.target()))
    return { risk: "sensitive", rememberable: false, reasonCode: "outside-workspace", workspacePath: cwd };
  if (tool.name === "bash" && classification.risk !== "read-only" && !sandbox &&
      classification.reasonCode !== "inline-code" &&
      (lifecycle?.hasEnforcedSandbox || lifecycle?.hasBoundedExecution))
    return { risk: "unclassified", rememberable: false, reasonCode: "sandbox-unavailable", workspacePath: cwd };
  if (classification.reasonCode === "inline-code" && sandbox)
    return { ...classification, risk: "ordinary-mutation", rememberable: true, workspacePath: cwd };
  return result;
}
