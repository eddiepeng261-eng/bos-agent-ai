import { CubeIcon } from "./ui/CubeIcon";
/** Original Figma vectors, rendered at their exported dimensions. */
const dimensions = {
  doctor: [16, 16],
  more: [20, 20],
  inspector: [16, 16],
  newChat: [16, 16],
  plus: [16, 16],
  search: [16, 16],
  work: [16, 16],
  chat: [16, 16],
  collapse: [16, 16],
  newTask: [16, 16],
  scheduled: [16, 16],
  folderOpen: [16, 16],
  folder: [16, 16],
  mobile: [16, 16],
  settings: [16, 16],
  attachment: [20, 20],
  approval: [12.8012, 13.6433],
  chevron: [16, 16],
  send: [18, 18],
  composerFolder: [18, 18],
  queuedMessage: [16, 16],
  steer: [16, 16],
  queuedTrash: [16, 16],
} as const;

const queueIcons: Partial<Record<keyof typeof dimensions, string>> = {
  queuedMessage: "queued-message",
  steer: "steer",
  queuedTrash: "trash",
};

/** Cube Work/Shell and Chat/HomeWorkspace assets, kept at export dimensions. */
const cubeIcons: Partial<Record<keyof typeof dimensions, string>> = {
  collapse: "sidebar",
  search: "search",
  newTask: "edit",
  newChat: "edit",
  scheduled: "clock",
  plus: "plus",
  folder: "folder",
  folderOpen: "folder-open",
  mobile: "mobile",
  settings: "settings",
  doctor: "doctor",
  more: "more",
  inspector: "inspector",
  attachment: "attach",
  chevron: "chevron",
  send: "send",
};

/** Icons that only exist with the chat theme in assets/chat. */
const chatIcons: Partial<Record<keyof typeof dimensions, true>> = {
  newChat: true,
  plus: true,
};

export function WorkspaceIcon({
  name,
  chat = false,
  size,
}: {
  name: keyof typeof dimensions;
  chat?: boolean;
  size?: number;
}) {
  const [width, height] = size
    ? [size, size]
    : chat && name === "chat"
      ? [16, 16]
      : dimensions[name];
  if (name === "chat" || name === "queuedMessage")
    return <CubeIcon name="chat" size={width} />;
  if (name === "queuedTrash") return <CubeIcon name="trash-bin" size={width} />;
  if (name === "composerFolder") return <CubeIcon name="folder" size={width} />;
  if (name === "approval") return <CubeIcon name="hand" size={16} />;
  const cube = cubeIcons[name];
  if (cube) {
    const openFolder = name === "folderOpen";
    return (
      <span
        className="cube-workspace-icon-slot"
        style={{ width, height }}
        aria-hidden="true"
      >
        <img
          className={`cube-workspace-icon${name === "send" ? " cube-workspace-send-icon" : ""}`}
          src={`assets/cube-workspace/cube-${cube}.svg`}
          width={openFolder ? 13.978 : width}
          height={openFolder ? 12 : height}
          alt=""
        />
      </span>
    );
  }
  const src = queueIcons[name]
    ? `assets/message-queue/${queueIcons[name]}.svg`
    : name === "work" && chat
      ? "assets/workspace/workNormal.svg"
      : `assets/${chat && chatIcons[name] ? "chat" : "workspace"}/${name}.svg`;
  return (
    <img
      className={name === "send" ? "block shrink-0" : "design-icon"}
      src={src}
      width={width}
      height={height}
      style={{ width, height }}
      alt=""
      aria-hidden
    />
  );
}
