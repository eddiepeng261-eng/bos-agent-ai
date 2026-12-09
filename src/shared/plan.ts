import { z } from "zod";

export const PLAN_SYSTEM_PROMPT = `当前是 Plan 模式：只能只读勘察仓库，禁止修改文件、执行会改系统的命令或调用 MCP。
请先用只读工具了解现状，再按下面结构输出方案，不要写闲聊，不要用代码围栏包住整个方案。

PLAN
1. <步骤标题>
files: <拟改的相对路径，逗号分隔；没有则写 none>
check: <验收命令；没有则写 none>
risk: <风险或依赖>

2. <下一步>
files: none
check: none
risk: none`;

export const INIT_AGENTS_PROMPT =
  "请先不要改文件。根据仓库现状起草一份 AGENTS.md，结构固定为下面三块。如果根目录或子目录已有 AGENTS.md，只提议增补，不要覆盖。\n\n## 命令\n安装、测试、类型检查、构建和常用脚本。\n\n## 约束\n目录边界、不能自动 commit/push、密钥与 .env、以及 Agent 不该做的事。\n\n## 完成标准\n怎样算做完：测试、类型检查、需要人工看的结果。";

export const planStepSchema = z
  .object({
    id: z.string().min(1).max(64),
    title: z.string().min(1).max(240),
    files: z.array(z.string().min(1).max(4096)).max(40),
    check: z.string().max(500),
    risk: z.string().max(500),
    included: z.boolean(),
  })
  .strict();
export type PlanStep = z.infer<typeof planStepSchema>;
export type PlanStepView = Readonly<Omit<PlanStep, "files">> & {
  readonly files: readonly string[];
};

export const planDraftSchema = z
  .object({
    unstructured: z.boolean(),
    source: z.string().max(100000),
    steps: z.array(planStepSchema).max(40),
  })
  .strict();
export type PlanDraft = z.infer<typeof planDraftSchema>;
export type PlanDraftView = Readonly<Omit<PlanDraft, "steps">> & {
  readonly steps: readonly PlanStepView[];
};

function stepId(index: number): string {
  return `step-${index + 1}`;
}

function splitList(value: string): string[] {
  if (!value || /^none$/i.test(value.trim())) return [];
  return value
    .split(/[,，]/)
    .map((item) => item.trim().replaceAll("\\", "/"))
    .filter(Boolean)
    .slice(0, 40);
}

function field(body: string, name: string): string {
  const match = body.match(
    new RegExp(`(?:^|\\n)\\s*${name}\\s*[:：]\\s*([^\\n]*)`, "i"),
  );
  return match?.[1]?.trim() ?? "";
}

function parseJsonPlan(text: string): PlanDraft | null {
  const match = text.match(/\{[\s\S]*"steps"\s*:\s*\[[\s\S]*\][\s\S]*\}/);
  if (!match) return null;
  try {
    const parsed: unknown = JSON.parse(match[0]);
    if (!parsed || typeof parsed !== "object" || !("steps" in parsed))
      return null;
    const steps = (parsed as { steps: unknown }).steps;
    if (!Array.isArray(steps) || steps.length === 0) return null;
    const mapped: PlanStep[] = [];
    for (const [index, raw] of steps.entries()) {
      if (!raw || typeof raw !== "object") continue;
      const row = raw as Record<string, unknown>;
      const title =
        typeof row.title === "string"
          ? row.title.trim()
          : typeof row.name === "string"
            ? row.name.trim()
            : "";
      if (!title) continue;
      const files = Array.isArray(row.files)
        ? row.files.filter((item): item is string => typeof item === "string")
        : splitList(typeof row.files === "string" ? row.files : "");
      mapped.push({
        id: stepId(mapped.length),
        title: title.slice(0, 240),
        files: files.map((item) => item.replaceAll("\\", "/")).slice(0, 40),
        check:
          typeof row.check === "string"
            ? row.check.slice(0, 500)
            : typeof row.accept === "string"
              ? row.accept.slice(0, 500)
              : "",
        risk: typeof row.risk === "string" ? row.risk.slice(0, 500) : "",
        included: true,
      });
      if (index >= 39) break;
    }
    if (!mapped.length) return null;
    return { unstructured: false, source: text, steps: mapped };
  } catch {
    return null;
  }
}

function parseMarkdownPlan(text: string): PlanDraft | null {
  const marker = text.search(/^\s*PLAN\b/im);
  const body = marker >= 0 ? text.slice(marker) : text;
  const matches = [
    ...body.matchAll(
      /(?:^|\n)\s*(\d+)[.)、]\s+([^\n]+)([\s\S]*?)(?=(?:\n\s*\d+[.)、]\s+)|\n#|\s*$)/g,
    ),
  ];
  if (matches.length < 1) return null;
  const steps: PlanStep[] = [];
  for (const match of matches.slice(0, 40)) {
    const title = match[2]?.trim() ?? "";
    if (!title) continue;
    const block = match[3] ?? "";
    steps.push({
      id: stepId(steps.length),
      title: title.slice(0, 240),
      files: splitList(field(block, "files")),
      check: field(block, "check").slice(0, 500),
      risk: field(block, "risk").slice(0, 500),
      included: true,
    });
  }
  if (steps.length < 2 && marker < 0) return null;
  if (!steps.length) return null;
  return { unstructured: false, source: text, steps };
}

export function parsePlanDraft(text: string): PlanDraft {
  const trimmed = text.trim();
  if (!trimmed)
    return {
      unstructured: true,
      source: "",
      steps: [
        {
          id: "step-1",
          title: "未结构化方案",
          files: [],
          check: "",
          risk: "",
          included: true,
        },
      ],
    };
  return (
    parseJsonPlan(trimmed) ??
    parseMarkdownPlan(trimmed) ?? {
      unstructured: true,
      source: trimmed,
      steps: [
        {
          id: "step-1",
          title: "未结构化方案",
          files: [],
          check: "",
          risk: "",
          included: true,
        },
      ],
    }
  );
}

export function implementPlanPrompt(draft: PlanDraftView): string {
  const steps = draft.steps.filter((step) => step.included);
  if (!steps.length) return "请按刚才的方案实施。不要改未列入的文件。";
  const lines = [
    "请按下面勾选的步骤实施。不要改未列入的文件；改完说明如何验证。",
    "",
  ];
  steps.forEach((step, index) => {
    lines.push(`${index + 1}. ${step.title}`);
    if (step.files.length) lines.push(`   拟改文件：${step.files.join("、")}`);
    if (step.check) lines.push(`   验收：${step.check}`);
    if (step.risk) lines.push(`   风险：${step.risk}`);
  });
  return lines.join("\n");
}

export function planCheckPrompt(draft: PlanDraftView): string | null {
  const commands = draft.steps
    .filter((step) => step.included && step.check.trim())
    .map((step) => step.check.trim());
  if (!commands.length) return null;
  return `请运行这些验收命令，并把结果告诉我（需要审批）：\n${commands.map((item) => `- ${item}`).join("\n")}`;
}
