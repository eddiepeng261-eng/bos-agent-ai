import { useEffect, useRef, type ReactNode } from "react";
import type { SdkDirectorySnapshot } from "../../shared/sdk-directory";
import { usePagedDirectory } from "./PagedDirectory";

const headingHeight = 32;
type ProjectRow = NonNullable<SdkDirectorySnapshot["pinnedProjects"]>[number];

/** Sparse project headings share the sidebar's viewport scheduler with Feed rows. */
export function PinnedProjectRows({ render }: {
  render(project: ProjectRow): ReactNode;
}) {
  const directory = usePagedDirectory();
  const viewport = directory?.viewport;
  const count = directory?.snapshot?.lists.find((list) => list.scope === "pin-project")?.count ?? 0;
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!viewport || !root.current) return;
    const element = root.current;
    const scroller = element.closest(".workspace-sections");
    const unregister = viewport.register(() => {
      if (element.closest('[aria-hidden="true"]')) return;
      const clip = scroller?.getBoundingClientRect();
      const top = Math.max(0, clip?.top ?? 0);
      const bottom = Math.min(innerHeight, clip?.bottom ?? innerHeight);
      let start = count, end = 0;
      for (const row of element.children) {
        const rect = row.getBoundingClientRect();
        if (rect.bottom <= top || rect.top >= bottom) continue;
        const first = Number(row.getAttribute("data-project-position"));
        const gap = Number(row.getAttribute("data-project-gap"));
        const from = gap ? Math.max(0, Math.floor((top - rect.top) / headingHeight)) : 0;
        const to = gap ? Math.min(gap, Math.ceil((bottom - rect.top) / headingHeight)) : 1;
        start = Math.min(start, first + from);
        end = Math.max(end, first + to);
      }
      if (start < end) return { scope: "pin-project", start, end: Math.min(end, start + 24) };
    });
    const observer = new ResizeObserver(viewport.queue);
    observer.observe(element);
    if (scroller) observer.observe(scroller);
    return () => {
      observer.disconnect();
      unregister();
    };
  }, [viewport, count]);
  if (!count) return null;
  const projects = [...(directory?.snapshot?.pinnedProjects ?? [])]
    .filter((row) => row.position < count)
    .sort((a, b) => a.position - b.position);
  const rows: ReactNode[] = [];
  let position = 0;
  function gap(end: number) {
    if (end <= position) return;
    const length = end - position;
    rows.push(<div key={`gap:${position}`} aria-hidden="true"
      data-project-position={position} data-project-gap={length}
      style={{ height: length * headingHeight }} />);
  }
  for (const project of projects) {
    gap(project.position);
    rows.push(<div key={project.id} data-project-position={project.position}>{render(project)}</div>);
    position = project.position + 1;
  }
  gap(count);
  return <div ref={root}>{rows}</div>;
}
