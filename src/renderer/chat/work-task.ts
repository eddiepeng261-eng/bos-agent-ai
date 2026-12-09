/** Parsing and prompt shaping for the read-only Work task card. */
export type WorkTaskDraft = {
  title: string;
  goal: string;
  instructions: string;
  acceptanceCriteria: string[];
};

export function workTaskDraft(args: string): WorkTaskDraft | null {
  try {
    const value: unknown = JSON.parse(args);
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const task = value as Record<string, unknown>;
    if (
      typeof task.title !== "string" ||
      !task.title.trim() ||
      typeof task.goal !== "string" ||
      !task.goal.trim() ||
      typeof task.instructions !== "string" ||
      !task.instructions.trim() ||
      !Array.isArray(task.acceptanceCriteria) ||
      !task.acceptanceCriteria.every(
        (criterion) => typeof criterion === "string" && criterion.trim(),
      )
    )
      return null;
    return {
      title: task.title.trim(),
      goal: task.goal.trim(),
      instructions: task.instructions.trim(),
      acceptanceCriteria: task.acceptanceCriteria.map((criterion) => criterion.trim()),
    };
  } catch {
    return null;
  }
}

export function workTaskPrompt(
  task: WorkTaskDraft,
  headings: { goal: string; instructions: string; acceptance: string },
): string {
  return [
    `# ${task.title}`,
    "",
    `## ${headings.goal}`,
    task.goal,
    "",
    `## ${headings.instructions}`,
    task.instructions,
    "",
    `## ${headings.acceptance}`,
    ...task.acceptanceCriteria.map((criterion) => `- ${criterion}`),
  ].join("\n");
}

