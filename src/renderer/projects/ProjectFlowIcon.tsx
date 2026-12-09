import type { CSSProperties } from "react";

const sizes = {
  search: 16,
  folder: 16,
  "folder-selected": 16,
  "folder-plus": 16,
  check: 16,
  "search-clear": 26.6667,
  "source-folder": 32,
  "source-chevron": 20,
  "source-add": 20,
  "dialog-close": 32,
  "source-chevron-disabled": 20,
  "source-add-disabled": 20,
  submitting: 24,
  "context-folder": 14,
} as const;

/** Exact Figma exports, kept local and at their intrinsic SVG dimensions.
 * Like CubeIcon, the mask consumes semantic theme color without rewriting SVGs. */
export function ProjectFlowIcon({
  name,
  className = "",
}: {
  name: keyof typeof sizes;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      data-project-asset={name}
      className={`project-flow-icon ${className}`.trim()}
      style={
        {
          width: sizes[name],
          height: sizes[name],
          maskImage: `url("assets/project-flow/${name}.svg")`,
        } as CSSProperties
      }
    />
  );
}
