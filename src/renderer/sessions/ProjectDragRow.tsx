import { useState, type ReactNode } from "react";

const dragType = "application/x-bosagent-work-project";

export function ProjectDragRow({
  id,
  enabled,
  onMove,
  children,
}: {
  id: string;
  enabled: boolean;
  onMove?: (
    source: string,
    target: string,
    position: "before" | "after",
  ) => void;
  children: ReactNode;
}) {
  const [position, setPosition] = useState<"before" | "after" | null>(null);
  return (
    <div
      className="relative"
      draggable={enabled && !!onMove}
      onDragStart={(event) => {
        if (!enabled || !onMove) return;
        event.dataTransfer.setData(dragType, id);
        event.dataTransfer.effectAllowed = "move";
      }}
      onDragEnd={() => setPosition(null)}
      onDragOver={(event) => {
        if (!enabled || !onMove || !event.dataTransfer.types.includes(dragType))
          return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        const rect = event.currentTarget.getBoundingClientRect();
        setPosition(
          event.clientY < rect.top + rect.height / 2 ? "before" : "after",
        );
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          setPosition(null);
      }}
      onDrop={(event) => {
        const source = event.dataTransfer.getData(dragType);
        if (!enabled || !onMove || !source) return;
        event.preventDefault();
        const rect = event.currentTarget.getBoundingClientRect();
        onMove(
          source,
          id,
          event.clientY < rect.top + rect.height / 2 ? "before" : "after",
        );
        setPosition(null);
      }}
    >
      {children}
      {position && (
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-x-0 z-10 h-0.5 bg-accent ${position === "before" ? "top-0" : "bottom-0"}`}
        />
      )}
    </div>
  );
}
