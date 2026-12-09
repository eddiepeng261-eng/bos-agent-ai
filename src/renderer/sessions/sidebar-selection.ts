import { useState } from "react";
/** A session can have several navigation entrances, but only one current marker. */
export type SidebarSelection = { id: string; location: string };

export function resolveSidebarSelection(
  currentId: string | undefined,
  entrances: readonly SidebarSelection[],
  preferred?: SidebarSelection,
): string | undefined {
  if (!currentId) return undefined;
  const current = entrances.filter((entry) => entry.id === currentId);
  return (
    current.find(
      (entry) =>
        entry.location === preferred?.location && preferred.id === currentId,
    ) ?? current[0]
  )?.location;
}

// Row owners report their actual rendered page/window rather than cached feeds.
export function useSidebarSelectionVisibility() {
  const [visible, setVisible] = useState<Record<string, readonly string[]>>({});
  return {
    report(location: string, ids: readonly string[]) {
      setVisible((old) =>
        old[location]?.join("\0") === ids.join("\0")
          ? old
          : { ...old, [location]: ids },
      );
    },
    includes(location: string, id: string, fallback: boolean) {
      return visible[location]?.includes(id) ?? fallback;
    },
  };
}
