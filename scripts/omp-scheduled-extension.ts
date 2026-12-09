import { z } from "zod";
import {
  normalizeScheduledToolParamsInput,
  scheduledToolParamsSchema,
} from "../src/shared/scheduled-model.ts";

import { scheduledManagementParamsSchema, scheduledManagementToolInputSchema } from "../src/shared/scheduled-management-tool.ts";
import { createHostExtensionBridge } from "./omp-extension-bridge.ts";

/** Fixed, application-managed extension. Main remains the sole schedule owner. */
export default function (pi: any) {
  if (process.env.BOSAGENT_PERMISSION_PROFILE !== "default")
    throw new Error("Scheduled tool binding unavailable");
  const bridge = createHostExtensionBridge({
    url: process.env.BOSAGENT_SCHEDULED_TOOL_URL,
    token: process.env.BOSAGENT_SCHEDULED_TOOL_TOKEN,
    directory: process.env.BOSAGENT_SCHEDULED_SESSION_DIRECTORY,
    unavailableMessage: "Scheduled tool binding unavailable",
    invalidMessage: "Invalid scheduled tool binding",
  })!;
  pi.registerTool({
    name: "create_scheduled_task",
    label: "Create scheduled task",
    approval: "write",
    loadMode: "essential",
    description:
      "Create a scheduled, read-only Ask task in the current project while Bosagent is running. Required arguments: name (short title), prompt (the exact task instructions), and schedule. schedule must be one of {type:'daily', localTime:'18:00', timeZone:'Asia/Shanghai'}, {type:'weekly', weekdays:[1,2,3,4,5], localTime:'18:00', timeZone:'Asia/Shanghai'}, {type:'monthly', dayOfMonth:1, localTime:'18:00', timeZone:'Asia/Shanghai'}, {type:'once', at:'2026-10-23T10:00:00.000Z'}, or {type:'interval', everyMinutes:60}. mode is optional: followUp (default) runs the task in this conversation on every trigger, so each run sees the latest context and waits when you are working here; independent starts a new session for every run. Use followUp when the user asks to keep following an object or continue this discussion, and independent when the user asks for a fresh repeated run. enabled is optional and defaults to true. misfirePolicy is optional and decides what happens when the app was not running at the due time: reminder (one-off reminder, up to 15 minutes late), onceCheck (one-off read-only check, up to 24 hours), recurringCheck (recurring read-only check, catches up the latest due point within 24 hours), followUp (continues this conversation, at most 5 minutes late), sideEffect (changes files or sends something, never catches up). Omit it when the task has side effects or you are unsure. endsAt is optional and stops the plan from scheduling itself after that instant; a follow-up ends 24 hours after creation unless you pass one. stopCondition is optional: when set, a successful run that observes this goal met ends future scheduling. Ask the user to clarify missing instructions, time, recurrence or timezone; do not invent them. Approval follows the current permission mode. For a self-contained scheduled data check, use mode independent. To have the application run a fixed read-only MCP query before analysis, set readQuery to {server, tool, argumentsJson}, using the exact configured HTTP MCP server and read-only tool names and fixed non-secret JSON object arguments the user specified. This requires explicit approval and an independent run. Never guess the connection, tool, or query arguments. Use the task prompt only to describe how to analyze the result. Return the actual saved task summary.",
    parameters: z.toJSONSchema(scheduledToolParamsSchema, { io: "input" }),
    async execute(
      toolCallId: string,
      raw: unknown,
      signal: AbortSignal | undefined,
      _update: unknown,
      ctx: any,
    ) {
      const fail = (
        code: string,
        fields: Record<string, string> = {},
        hint?: string,
      ) => ({
        content: [{ type: "text", text: JSON.stringify({ error: { code, fields, ...(hint ? { hint } : {}) } }) }],
        isError: true,
        details: { error: code, fields, ...(hint ? { hint } : {}) },
      });
      try {
        if (
          process.env.BOSAGENT_PERMISSION_PROFILE !== "default" ||
          !bridge.isOwningMainSession(ctx)
        )
          return fail("permission_denied");
      } catch {
        return fail("permission_denied");
      }
      const parsed = scheduledToolParamsSchema.safeParse(
        normalizeScheduledToolParamsInput(raw),
      );
      if (!parsed.success) {
        const fields: Record<string, string> = {};
        for (const issue of parsed.error.issues) {
          const key = issue.path[0];
          if (["name", "prompt", "schedule", "enabled", "readQuery"].includes(String(key)))
            fields[String(key)] = "invalid";
        }
        return fail(
          "validation_failed",
          fields,
          "Invalid arguments: provide a non-empty name and prompt; schedule must be a schedule object using the documented fields; enabled must be boolean when provided.",
        );
      }
      const payload = { toolCallId, params: parsed.data };
      const request = async (path: string) => {
        const response = await bridge.postJson(path, payload, {
          signal,
          timeoutMs: 10000,
        });
        const value = await response.json();
        return { ok: response.ok, value };
      };
      try {
        const created = await request("/create");
        if (!created.ok)
          return fail(
            created.value.error?.code ?? "operation_failed",
            created.value.error?.fields ?? {},
            created.value.error?.code === "permission_denied" && parsed.data.readQuery
              ? "Scheduled queries require a configured HTTP MCP server and an explicit approval for this exact query."
              : created.value.error?.code === "validation_failed"
              ? "The schedule was not accepted. Check required name, prompt, and schedule fields, then retry with the documented schedule shape."
              : created.value.error?.code === "task_limit"
              ? "The 50-task limit has been reached. Tell the user to delete tasks to free a slot before trying again."
              : undefined,
          );
        return {
          content: [{ type: "text", text: JSON.stringify(created.value) }],
          details: created.value,
        };
      } catch {
        // A disconnected response cannot prove that the host commit failed.
        if (!signal?.aborted)
          try {
            const recovered = await request("/recover");
            if (recovered.ok)
              return {
                content: [
                  { type: "text", text: JSON.stringify(recovered.value) },
                ],
                details: recovered.value,
              };
          } catch {}
        return fail(signal?.aborted ? "request_cancelled" : "operation_failed");
      }
    },
  });
  pi.registerTool({
    name: "manage_scheduled_tasks",
    label: "Manage scheduled tasks",
    approval: "write",
    loadMode: "essential",
    description: "Manage scheduled tasks in the current project. First list to obtain taskId, version and activeRunId; use the exact IDs, never guess. Actions: list (read only), pause (disable future triggers, does not stop an active run), resume (enable future triggers; expired one-off times must be edited in Settings), stop (stop only the specified active runId, leaves future triggers unchanged), delete (remove the plan and local run records; result conversations remain). Mutations require taskId and expectedVersion from list; approval follows the current permission mode. stop also requires runId. Return the saved result. Do not create probe tasks to discover valid schedules.",
    parameters: z.toJSONSchema(scheduledManagementToolInputSchema, { io: "input" }),
    async execute(toolCallId: string, raw: unknown, signal: AbortSignal | undefined, _update: unknown, ctx: any) {
      const fail = (code: string, fields = {}) => ({
        content: [{ type: "text", text: JSON.stringify({ error: { code, fields } }) }],
        isError: true, details: { error: code, fields },
      });
      try {
        if (
          process.env.BOSAGENT_PERMISSION_PROFILE !== "default" ||
          !bridge.isOwningMainSession(ctx)
        )
          return fail("permission_denied");
      } catch { return fail("permission_denied"); }
      const parsed = scheduledManagementParamsSchema.safeParse(raw);
      if (!parsed.success) return fail("validation_failed");
      // The same tool call uses the host's durable command receipt on a lost response.
      const request = async () => {
        const response = await bridge.postJson(
          "/manage",
          { toolCallId, params: parsed.data },
          { signal, timeoutMs: 10000 },
        );
        const value = await response.json();
        return response.ok
          ? { content: [{ type: "text", text: JSON.stringify(value) }], details: value }
          : fail(value.error?.code ?? "operation_failed", value.error?.fields ?? {});
      };
      try { return await request(); }
      catch {
        if (!signal?.aborted && parsed.data.action !== "stop")
          try { return await request(); } catch { /* Keep an unknown outcome explicit. */ }
        return fail(signal?.aborted ? "request_cancelled" : "operation_failed");
      }
    },
  });

}
