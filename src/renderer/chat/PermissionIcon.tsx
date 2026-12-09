import type { PermissionTier } from "../../shared/permissions";

const tierIcons = {
  readonly: "hand",
  ask: "shield-check",
  auto: "shield-exclamation",
} as const;
type PermissionIconName =
  | (typeof tierIcons)[PermissionTier]
  | "shield-exclamation-heading"
  | "folder"
  | "terminal"
  | "earth"
  | "check";

/** Exact Figma exports at their native dimensions; masks inherit theme colors. */
export function PermissionIcon({
  tier,
  name,
  check = false,
  className = "",
}: {
  tier?: PermissionTier;
  name?: PermissionIconName;
  check?: boolean;
  className?: string;
}) {
  const icon = check ? "check" : tier ? tierIcons[tier] : (name ?? "hand");
  return (
    <span
      aria-hidden="true"
      className={`permission-icon permission-icon-${icon} ${className}`}
    />
  );
}
