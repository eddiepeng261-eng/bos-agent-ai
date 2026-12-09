import {
  skillInstallParameters,
  skillInstallParamsSchema,
  skillSearchParameters,
  skillSearchParamsSchema,
} from "../src/shared/skills.ts";
import { createHostExtensionBridge } from "./omp-extension-bridge.ts";

/** Fixed host tools; downloaded Skills remain data and cannot register code. */
export default function (pi: any) {
  if (
    process.env.BOSAGENT_SESSION_KIND !== "work" ||
    process.env.BOSAGENT_PERMISSION_PROFILE !== "default"
  )
    throw new Error("Skill installation capability unavailable.");
  const bridge = createHostExtensionBridge({
    url: process.env.BOSAGENT_SKILLS_URL,
    token: process.env.BOSAGENT_SKILLS_TOKEN,
    directory: process.env.BOSAGENT_SKILLS_SESSION_DIRECTORY,
    unavailableMessage: "Skill installation capability unavailable.",
    invalidMessage: "Invalid Skill capability.",
  })!;
  for (const install of [false, true])
    pi.registerTool({
      name: install ? "install_skill" : "search_skills",
      label: install ? "Install Skill" : "Search Skills",
      approval: install ? "write" : "read",
      loadMode: "essential",
      strict: false,
      description: install
        ? "Install a Skill in Bosagent Settings → Skill collection only when the user asks. source=skillhub requires an exact slug returned by search_skills, source=local requires a user-provided absolute Skill directory. Use copy for SkillHub; copy or reference for local. Default to project scope when this conversation has a project; use global only when the user explicitly requests it. Do not invent paths, slugs or permissions. Installation does not execute scripts. After success, it is enabled and will load on the next user request after this turn settles."
        : "Search the public SkillHub catalog when the user asks to find or install a Skill. Each page is bounded; query filters that page only, not the entire site. Browse additional pages if needed. Return exact names and slugs before installing. This does not install or enable anything.",
      parameters: install ? skillInstallParameters : skillSearchParameters,
      async execute(
        toolCallId: string,
        raw: unknown,
        signal: AbortSignal | undefined,
        _update: unknown,
        ctx: any,
      ) {
        try {
          if (!bridge.isOwningMainSession(ctx))
            throw new Error(
              "Skill tools are limited to the owning Work session.",
            );
          const params = install
            ? skillInstallParamsSchema.parse(raw)
            : skillSearchParamsSchema.parse(raw);
          const response = await bridge.postJson(
            install ? "/install" : "/search",
            install ? { toolCallId, params } : params,
            { signal, timeoutMs: 180_000 },
          );
          const result = await response.json();
          return {
            content: [{ type: "text", text: JSON.stringify(result) }],
            ...(response.ok ? { details: result } : { isError: true }),
          };
        } catch {
          return {
            content: [
              {
                type: "text",
                text: "Skill operation did not return a confirmed result. Check Settings → Skill collection before retrying.",
              },
            ],
            isError: true,
          };
        }
      },
    });
}
