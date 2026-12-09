import { useTranslation } from "react-i18next";
import { CubeIcon } from "../ui/CubeIcon";
import { ContextMenuIcon } from "../ui/ContextMenuIcon";
import { btnIcon } from "../ui";
import { RowMenuButton } from "./RowMenuButton";

export function ChatGroupActions({
  pinned, onRename, onPin, onDelete, onCreate,
}: {
  pinned?: boolean;
  onRename(): void;
  onPin?(): void;
  onDelete(): void;
  onCreate(): void;
}) {
  const { t } = useTranslation();
  return (
    <div className="workspace-project-actions">
      <RowMenuButton contextTarget="[data-chat-group-header]" label={t("chatMode.groupMenu")}
        items={[
          { icon: <ContextMenuIcon name="rename" />, text: t("chatMode.edit"), onClick: onRename },
          ...(onPin ? [{
            icon: pinned ? <CubeIcon name="pin-slash" size={14} /> : <ContextMenuIcon name="pin" />,
            text: t(pinned ? "sessionList.unpin" : "sessionList.pin"),
            onClick: onPin,
          }] : []),
          { icon: <CubeIcon name="trash-bin" size={14} />, text: t("chatMode.deleteGroup"), danger: true, onClick: onDelete },
        ]}
      />
      <button type="button" className={`${btnIcon} workspace-project-create enabled:cursor-pointer`}
        title={t("chatMode.newChat")} aria-label={t("chatMode.newChat")} onClick={onCreate}>
        <CubeIcon name="pencil-to-square" size={16} aria-hidden="true" />
      </button>
    </div>
  );
}
