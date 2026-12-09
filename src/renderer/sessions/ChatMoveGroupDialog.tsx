import { useState } from "react";
import { ListBox, Modal, Select } from "@heroui/react";
import { useTranslation } from "react-i18next";
import type { ChatGroup } from "../../shared/chat";
import type { WorkspaceCommand } from "../../shared/workspace";
import { WorkspaceIcon } from "../WorkspaceIcon";
import { btn, btnPrimary } from "../ui";

export function ChatMoveGroupDialog({
  session,
  groups,
  execute,
  onClose,
}: {
  session: { id: string; chatGroupId?: string | null };
  groups: readonly ChatGroup[];
  execute: (command: WorkspaceCommand) => Promise<unknown>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [groupId, setGroupId] = useState(
    groups.some((group) => group.id === session.chatGroupId)
      ? session.chatGroupId!
      : (groups[0]?.id ?? ""),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const selectedGroupId = groups.some((group) => group.id === groupId)
    ? groupId
    : (groups[0]?.id ?? "");
  const selectedGroup = groups.find((group) => group.id === selectedGroupId);
  const move = async () => {
    if (saving || !selectedGroupId || selectedGroupId === session.chatGroupId)
      return;
    setSaving(true);
    setError("");
    try {
      const moved = await execute({
        action: "setChatGroup",
        sessionId: session.id,
        groupId: selectedGroupId,
      });
      if (!moved) throw new Error(t("app.operationFailed"));
      onClose();
    } catch {
      setError(t("app.operationFailed"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal.Root
      isOpen
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <Modal.Backdrop
        isDismissable={!saving}
        className="z-[300] bg-backdrop backdrop-blur-[2px]"
      >
        <Modal.Container size="sm">
          <Modal.Dialog
            data-testid="chat-move-group-dialog"
            className="rounded-2xl border border-border bg-background p-5 shadow-lg"
          >
            <Modal.Header className="mb-4">
              <Modal.Heading>{t("chatMode.moveTo")}</Modal.Heading>
            </Modal.Header>
            <Modal.Body>
              <Select
                aria-label={t("chatMode.groups")}
                className="w-full"
                value={selectedGroupId}
                isDisabled={saving || groups.length === 0}
                onChange={(value) => {
                  if (typeof value === "string") setGroupId(value);
                }}
              >
                <Select.Trigger
                  data-testid="chat-move-group-select"
                  className="workspace-select-trigger w-full"
                >
                  <Select.Value>{selectedGroup?.name ?? ""}</Select.Value>
                  <Select.Indicator>
                    <WorkspaceIcon name="chevron" chat />
                  </Select.Indicator>
                </Select.Trigger>
                <Select.Popover className="settings-select-popover select-scroll-popover">
                  <ListBox>
                    {groups.map((group) => (
                      <ListBox.Item
                        key={group.id}
                        id={group.id}
                        textValue={group.name}
                      >
                        {group.name}
                        <ListBox.ItemIndicator />
                      </ListBox.Item>
                    ))}
                  </ListBox>
                </Select.Popover>
              </Select>
              {error && <p role="alert" className="mt-3 text-danger">{error}</p>}
            </Modal.Body>
            <Modal.Footer className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                className={btn}
                disabled={saving}
                onClick={onClose}
              >
                {t("chatMode.cancel")}
              </button>
              <button
                type="button"
                className={btnPrimary}
                disabled={
                  saving ||
                  !selectedGroupId ||
                  selectedGroupId === session.chatGroupId
                }
                onClick={() => void move()}
              >
                {t("chatMode.confirmMove")}
              </button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal.Root>
  );
}
