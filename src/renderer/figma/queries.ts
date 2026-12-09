import { queryOptions } from "@tanstack/react-query";
import { desktopApi } from "../desktop-api";

export const figmaConnectionKey = ["figma-connection"] as const;
export function figmaConnectionQueryOptions() {
  return queryOptions({
    queryKey: figmaConnectionKey,
    queryFn: async () => {
      const result = await desktopApi().figma({ action: "read" });
      if (!result.ok) throw new Error(result.error.code);
      return result.snapshot;
    },
    retry: false,
    networkMode: "always",
    refetchOnWindowFocus: false,
    gcTime: 0,
  });
}
