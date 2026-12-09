import { z } from "zod";
import { scheduledChatDraftSchema } from "../src/shared/scheduled-model";

const taskSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    goal: z.string().trim().min(1).max(4000),
    instructions: z.string().trim().min(1).max(20000),
    acceptanceCriteria: z.array(z.string().trim().min(1).max(1000)).max(20),
  })
  .strict();
const taskJsonSchema = z.toJSONSchema(taskSchema);
const scheduledJsonSchema = z.toJSONSchema(scheduledChatDraftSchema, {
  io: "input",
});

/** Chat can draft a Work task or a scheduled task, but only the user saves them. */
export default function (pi: any) {
  if (
    process.env.BOSAGENT_SESSION_KIND !== "chat" ||
    process.env.BOSAGENT_PERMISSION_PROFILE !== "ask"
  )
    throw new Error("Chat task tool is only available in Chat Ask sessions");

  pi.registerTool({
    name: "draft_scheduled_task",
    label: "Draft scheduled task",
    approval: "read",
    loadMode: "essential",
    description:
      "Draft a scheduled task when the user explicitly asks to schedule recurring or later work. Use only requirements stated in this conversation; do not invent folders, projects, times, or timezones. This only prepares a read-only draft card and never saves or enables a task. The user must confirm the draft in Work. Use stopCondition only when the user names a completion goal; omit it otherwise. Chat has no project context, so leave the project unset and mention that the task will run without a project until the user picks one in Work.",
    parameters: scheduledJsonSchema,
    async execute(_toolCallId: string, raw: unknown) {
      const parsed = scheduledChatDraftSchema.safeParse(raw);
      if (!parsed.success) {
        return {
          content: [{ type: "text", text: "Scheduled task details were invalid." }],
          isError: true,
        };
      }
      return {
        content: [{ type: "text", text: JSON.stringify(parsed.data) }],
        details: parsed.data,
      };
    },
  });

  pi.registerTool({
    name: "create_work_task",
    label: "Draft Work task",
    approval: "read",
    loadMode: "essential",
    description:
      "Draft a structured task for Bosagent Work when the user explicitly asks to turn this conversation into a Work task. Use only requirements stated in this conversation; do not invent folders, paths, deadlines, owners, or external actions. This only prepares a task card. The user must choose Create Work task before a Work session starts.",
    // OMP's tool-call validator consumes JSON Schema (or its own ArkType
    // schemas). A Zod instance from the app's dependency is not an OMP schema.
    parameters: taskJsonSchema,
    async execute(_toolCallId: string, raw: unknown) {
      const parsed = taskSchema.safeParse(raw);
      if (!parsed.success) {
        return {
          content: [{ type: "text", text: "Task details were invalid." }],
          isError: true,
        };
      }
      return {
        content: [{ type: "text", text: JSON.stringify(parsed.data) }],
        details: parsed.data,
      };
    },
  });
}
