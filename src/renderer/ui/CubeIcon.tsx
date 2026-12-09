import type { ComponentProps } from "react";

export type CubeIconName =
  | "server"
  | "file"
  | "flag"
  | "arrow-right"
  | "xmark"
  | "stop-fill"
  | "pin-slash"
  | "archive"
  | "trash-bin"
  | "plus"
  | "pencil-to-square"
  | "ellipsis"
  | "magnifier"
  | "folder"
  | "folder-plus"
  | "copy"
  | "check"
  | "cpu"
  | "brain"
  | "document"
  | "stop"
  | "arrow-down"
  | "chat"
  | "pencil"
  | "chevron-right"
  | "download"
  | "save"
  | "chevron-down"
  | "terminal"
  | "earth"
  | "code-fork"
  | "face-robot"
  | "list-check"
  | "wrench"
  | "folder-open"
  | "hand"
  | "key"
  | "pin"
  | "play"
  | "locked";

/** Original Cube regular SVGs, with theme color and scaled 32px geometry. */
export function CubeIcon({
  name,
  size = 16,
  className = "",
  style,
  ...props
}: Omit<ComponentProps<"span">, "children"> & {
  name: CubeIconName;
  size?: number;
}) {
  return (
    <span
      {...props}
      aria-hidden="true"
      data-cube-icon={name}
      className={`cube-icon cube-icon-${name} ${className}`.trim()}
      style={{ width: size, height: size, ...style }}
    />
  );
}
