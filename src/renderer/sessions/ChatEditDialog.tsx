import { useState } from "react";
import { createPortal } from "react-dom";
import { FocusScope } from "react-aria";
import { useTranslation } from "react-i18next";
import { CubeIcon } from "../ui/CubeIcon";
import { chatGroupNameSchema, sdkChatGroupNameSchema } from "../../shared/chat";
import type { WorkspaceCommand } from "../../shared/workspace";
import { btn, btnPrimary } from "../ui";

export type ChatEditTarget = {
  kind: "create" | "group" | "chat";
  id?: string;
  name: string;
};

export function ChatEditDialog({
  target,
  execute,
  onClose,
}: {
  target: ChatEditTarget;
  execute: (command: WorkspaceCommand) => Promise<unknown>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(target.name);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const title = t(
    target.kind === "create" ? "chatMode.addGroup" : "chatMode.edit",
  );
  const creatingGroup = target.kind === "create";
  const save = async () => {
    if (saving) return;
    const parsed = (target.kind === "chat" ? chatGroupNameSchema : sdkChatGroupNameSchema).safeParse(name);
    if (!parsed.success) {
      setError(t(target.kind === "chat" ? "chatMode.invalidName" : "chatMode.invalidGroupName"));
      return;
    }
    setSaving(true);
    try {
      const saved = await execute(
        target.kind === "create"
          ? { action: "createChatGroup", name: parsed.data }
          : target.kind === "group"
            ? {
                action: "renameChatGroup",
                groupId: target.id!,
                name: parsed.data,
              }
            : { action: "rename", sessionId: target.id!, name: parsed.data },
      );
      if (!saved) throw new Error(t("app.operationFailed"));
      onClose();
    } catch {
      setError(t("app.operationFailed"));
    } finally {
      setSaving(false);
    }
  };
  return createPortal(
    <div
      className="cube-modal-backdrop fixed inset-0 z-50 grid place-items-center"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          if (!saving) onClose();
        }
      }}
    >
      <FocusScope contain restoreFocus autoFocus>
      <form
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`cube-chat-edit-dialog border border-border shadow-lg ${
          creatingGroup
            ? "flex w-[440px] max-w-[calc(100vw-32px)] flex-col gap-4 rounded-2xl bg-surface p-6"
            : "w-[360px] max-w-[90vw] rounded-2xl bg-surface p-5"
        }`}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <div
          className={`flex items-center justify-between ${creatingGroup ? "gap-2" : "mb-4"}`}
        >
          <h2 className={creatingGroup ? "text-lg leading-[22px] font-medium" : undefined}>
            {title}
          </h2>
          <button
            type="button"
            aria-label={t("chatMode.cancel")}
            disabled={saving}
            onClick={onClose}
            className={`enabled:cursor-pointer disabled:cursor-not-allowed! ${creatingGroup ? "flex size-4 shrink-0 items-center justify-center" : ""}`}
          >
            <CubeIcon name="xmark" size={16} />
          </button>
        </div>
        {creatingGroup && (
          <label className="flex flex-col gap-2 text-sm text-foreground">
            {t("chatMode.name")}
            <input
              className="field-input w-full rounded-xl px-3 py-1.5 text-sm leading-[26px]"
              autoFocus
              aria-label={t("chatMode.name")}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
        )}
        {!creatingGroup && (
          <input
            className="field-input w-full"
            autoFocus
            maxLength={target.kind === "chat" ? 120 : undefined}
            aria-label={t("chatMode.name")}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        )}
        {error && <p role="alert">{error}</p>}
        <div
          className={`flex h-10 items-center justify-end gap-2 ${creatingGroup ? "" : "mt-4"}`}
        >
          <button
            type="button"
            className={btn}
            disabled={saving}
            onClick={onClose}
          >
            {t("chatMode.cancel")}
          </button>
          <button
            type="submit"
            className={btnPrimary}
            disabled={saving}
          >
            {t("chatMode.save")}
          </button>
        </div>
      </form>
      </FocusScope>
    </div>,
    document.body,
  );
}
