import { CubeIcon } from "./CubeIcon";

const sources = { pin: "pin", rename: "pencil", delete: "trash-bin" } as const;

export function ContextMenuIcon({ name }: { name: keyof typeof sources }) {
  return (
    <span className="bos-context-menu-icon">
      <CubeIcon
        name={sources[name]}
        size={14}
        data-menu-icon={name}
        aria-hidden="true"
      />
    </span>
  );
}
