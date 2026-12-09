import { z } from "zod";
import { projectFolderRenameParams } from "../src/shared/project-folder-rename.ts";
import { createHostExtensionBridge } from "./omp-extension-bridge.ts";

/** Host owns the rename; the running process keeps its old sandbox until the next prompt. */
export default function (pi: any) {
  if (process.env.BOSAGENT_PERMISSION_PROFILE !== "default") return;
  const bridge = createHostExtensionBridge({
    url: process.env.BOSAGENT_PROJECT_RENAME_URL,
    token: process.env.BOSAGENT_PROJECT_RENAME_TOKEN,
    directory: process.env.BOSAGENT_PROJECT_RENAME_SESSION_DIRECTORY,
    invalidMessage: "Invalid project rename binding",
  });
  if (!bridge) return;
  let renamed = false,
    relocating = false;
  const preparedCalls = new Set<string>();
  pi.on("tool_call", (event: any) => {
    if (renamed || relocating)
      return {
        block: true,
        reason:
          "Finish this reply now. The next user turn starts in the new project folder.",
      };
    if (event.toolName === "rename_project_folder") {
      if (preparedCalls.size)
        return {
          block: true,
          reason:
            "Wait for other tools to finish, then call rename_project_folder alone.",
        };
      relocating = true;
    } else preparedCalls.add(event.toolCallId);
    return undefined;
  });
  pi.on("tool_result", (event: any) => {
    preparedCalls.delete(event.toolCallId);
    if (event.toolName === "rename_project_folder" && event.isError && !renamed)
      relocating = false;
  });
  pi.on("agent_end", () => {
    preparedCalls.clear();
    if (!renamed) relocating = false;
  });
  pi.registerTool({
    name: "rename_project_folder",
    label: "Rename project folder",
    approval: "write",
    loadMode: "essential",
    description:
      "Rename the current project's physical local folder to a sibling name. Use this instead of mv/os.rename for the project root. expectedCwd must be the current absolute project folder. Preserves chats and updates their folder bindings. Does not change the project's display name. Existing destinations, busy sibling sessions and managed worktrees are rejected. On success immediately finish your reply; do not call more tools in this turn. The next user turn continues in the new folder.",
    // OMP/provider adapters consume JSON Schema, not an application Zod instance.
    parameters: z.toJSONSchema(projectFolderRenameParams, { io: "input" }),
    async execute(
      toolCallId: string,
      raw: unknown,
      signal: AbortSignal | undefined,
      _update: unknown,
      ctx: any,
    ) {
      const fail = (error: string) => ({
        content: [{ type: "text", text: error }],
        isError: true,
      });
      if (renamed) return fail("permission_denied");
      try {
        if (!bridge.isOwningMainSession(ctx))
          return fail("permission_denied");
        const params = projectFolderRenameParams.parse(raw);
        const response = await bridge.postJson(
          "/rename",
          { toolCallId, params },
          { signal, timeoutMs: 30_000 },
        );
        const result = await response.json();
        if (!response.ok) return fail(result.error ?? "operation_failed");
        renamed = true;
        return {
          content: [{ type: "text", text: JSON.stringify(result) }],
          details: result,
        };
      } catch {
        // Transport failure cannot establish whether a filesystem commit took place.
        renamed = true;
        return fail(
          "Rename result unavailable. Finish this turn and check the project folder on the next user turn before reporting success or retrying.",
        );
      }
    },
  });
}
