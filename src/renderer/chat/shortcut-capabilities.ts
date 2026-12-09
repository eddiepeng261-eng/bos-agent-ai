import { useShortcutCopy } from "./shortcut-copy";
import { useQuery } from "@tanstack/react-query";
import { installedSkillsOptions } from "../settings/skills-queries";
import { mcpSettingsQueryOptions } from "../settings/mcp-queries";
import type { Suggestion } from "./SuggestList";

export function useSkillShortcuts(keyword: string | null, cwd?: string | null) {
  const copy = useShortcutCopy();
  const result = useQuery({ ...installedSkillsOptions(), enabled: keyword !== null });
  const needle = keyword?.toLocaleLowerCase();
  const showAll = needle !== undefined && "skills".startsWith(needle);
  return (result.data?.entries ?? [])
    .filter(item => item.scope === "global" || item.projectPath === cwd)
    .filter(item => needle !== undefined && (showAll || item.name.toLocaleLowerCase().includes(needle)))
    .map((item): Suggestion => {
      const reason = !item.enabled ? copy.skillDisabled : item.availability !== "ready" ? copy.skillUnavailable : undefined;
      return {
        id: `skill:${item.id}`, label: `/${item.name}`, hint: reason ?? item.description,
        disabled: !!reason,
        choice: { kind: "skill", id: item.id, label: item.name },
      };
    });
}

export function useMcpShortcuts(keyword: string | null, canUseMcp: boolean) {
  const copy = useShortcutCopy();
  const result = useQuery({ ...mcpSettingsQueryOptions(), enabled: keyword !== null });
  return (result.data?.servers ?? []).filter(server =>
    keyword !== null && server.name.toLocaleLowerCase().includes(keyword.toLocaleLowerCase()),
  ).map((server): Suggestion => {
    const reason = !canUseMcp ? copy.mcpMode : !server.enabled ? copy.mcpDisabled :
      server.oauth?.status === "needs_reauth" ? copy.mcpExpired :
      server.oauth && server.oauth.status !== "logged_in" ? copy.mcpReconnect : undefined;
    return {
      id: `mcp:${server.name}`, label: server.name, hint: reason ?? (server.oauth?.status === "logged_in" ? copy.mcpAuthorized : copy.mcpUnverified),
      symbol: "#", disabled: !!reason,
      choice: { kind: "mcp", id: server.name, label: server.name },
    };
  }).sort((a, b) => Number(a.disabled) - Number(b.disabled) || a.label.localeCompare(b.label));
}
