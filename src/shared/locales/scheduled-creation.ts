export const scheduledCreationZh = {
  create: "创建",
  withAgent: "通过 BosAgent 创建",
  manually: "手动创建",
  title: "标题",
  time: "时间",
  description: "描述",
  emptyHint: "通过 BosAgent 创建，或手动填写标题、时间和描述。",
  timingHint:
    "时间使用 {{timeZone}}，并随任务保存。电脑离线或上一轮仍在执行时，会跳过当次计划。",
  workPrompt:
    "帮我创建一个定时任务。请先和我确认任务标题、执行时间、重复规则和具体要做的事，再用定时任务工具创建。",
  draftReady: "定时任务提示词已填入。可以先编辑，再发送给 BosAgent。",
};

export const scheduledCreationEn: typeof scheduledCreationZh = {
  create: "Create",
  withAgent: "Create with BosAgent",
  manually: "Set up manually",
  title: "Title",
  time: "Time",
  description: "Description",
  emptyHint: "Create with BosAgent, or add a title, time and description.",
  timingHint:
    "Times use {{timeZone}}, saved with this task. If the computer is offline or a previous run is still active, that occurrence is skipped.",
  workPrompt:
    "Help me create a scheduled task. Confirm the title, execution time, recurrence and task instructions with me, then use the scheduled task tool to create it.",
  draftReady:
    "Your scheduled-task prompt is ready. Edit it, then send it to BosAgent.",
};
