import {
  infiniteQueryOptions,
  queryOptions,
  type QueryClient,
} from "@tanstack/react-query";
import { desktopApi } from "../desktop-api";
import type { SkillCatalogView, SkillSnapshotView } from "../../shared/skills";

export const skillsKey = ["settings", "skills"] as const;
export function installedSkillsOptions() {
  return queryOptions({
    queryKey: [...skillsKey, "installed"],
    queryFn: async ({ signal }): Promise<SkillSnapshotView> => {
      const result = await desktopApi().skills({ action: "list" });
      signal.throwIfAborted();
      if (!result.snapshot) throw new Error("Skill configuration unavailable.");
      return result.snapshot;
    },
    networkMode: "always",
    retry: false,
    staleTime: 0,
    gcTime: 60_000,
  });
}
export function skillCatalogOptions(scene: string | null) {
  return infiniteQueryOptions({
    queryKey: [...skillsKey, "catalog", scene],
    initialPageParam: 1,
    queryFn: async ({ signal, pageParam }): Promise<SkillCatalogView> => {
      const result = await desktopApi().skills({
        action: "browse",
        scene,
        page: pageParam,
      });
      signal.throwIfAborted();
      if (!result.catalog) throw new Error("SkillHub catalog unavailable.");
      return result.catalog;
    },
    getNextPageParam: (last) =>
      last.items.length > 0 && last.page * last.pageSize < last.total
        ? last.page + 1
        : undefined,
    networkMode: "online",
    retry: false,
    staleTime: 60_000,
    gcTime: 5 * 60_000,
  });
}
export function skillDocumentOptions(
  id: string | null,
  revision: string | null,
) {
  return queryOptions({
    queryKey: [...skillsKey, "detail", id, revision],
    enabled: Boolean(id && revision),
    queryFn: async ({ signal }) => {
      if (!id || !revision) throw new Error("Skill identity unavailable.");
      const result = await desktopApi().skills({ action: "detail", id });
      signal.throwIfAborted();
      if (!result.detail) throw new Error("Skill document unavailable.");
      return result.detail;
    },
    networkMode: "always",
    retry: false,
    staleTime: 0,
    gcTime: 60_000,
  });
}
export async function refreshSkills(client: QueryClient) {
  const keys = [
    [...skillsKey, "installed"],
    [...skillsKey, "detail"],
  ];
  await Promise.all(keys.map((queryKey) => client.cancelQueries({ queryKey })));
  await Promise.all(
    keys.map((queryKey) => client.invalidateQueries({ queryKey })),
  );
}
