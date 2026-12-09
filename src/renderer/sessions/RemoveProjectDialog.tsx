import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { FolderMinus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { btn } from "../ui";

/** Confirmation state belongs to this mounted dialog, not the directory list. */
export function RemoveProjectDialog({
  target: confirmRemove,
  onClose,
  onRemoveProject,
  onRemove,
}: {
  target: { key: string; name: string; named: boolean };
  onClose: () => void;
  onRemoveProject: (id: string) => Promise<void>;
  onRemove: (cwd: string) => void;
}) {
  const { t } = useTranslation();
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState("");
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !removing) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, removing]);
  return createPortal(
    <div
      className="fixed inset-0 z-[300] grid cursor-pointer place-items-center bg-backdrop p-4 backdrop-blur-[2px]"
      onClick={() => {
        if (!removing) {
          onClose();
          setRemoveError("");
        }
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="remove-project-title"
        aria-describedby="remove-project-description"
        className="w-full max-w-[400px] cursor-pointer rounded-xl border border-border bg-overlay p-5 text-overlay-foreground shadow-overlay"
        onClick={(event) => event.stopPropagation()}
      >
        <h3
          id="remove-project-title"
          className="m-0 text-[15px] font-bold text-foreground"
        >
          {t("sessionList.removeProjectTitle", {
            name: confirmRemove.name,
          })}
        </h3>
        <p
          id="remove-project-description"
          className="mt-2 mb-0 text-[14px] leading-relaxed break-words text-muted"
        >
          {t("editProject.removeDescription")}
        </p>
        {removeError && <p role="alert">{removeError}</p>}
        <div className="mt-4 flex justify-end gap-2">
          <button
            className={`${btn || ""} enabled:cursor-pointer disabled:cursor-not-allowed!`}
            onClick={() => {
              if (!removing) {
                onClose();
                setRemoveError("");
              }
            }}
            autoFocus
          >
            {t("sessionList.cancel")}
          </button>
          <button
            className={`${btn} border-danger/30 bg-danger-soft text-danger-soft-foreground enabled:hover:border-danger enabled:hover:bg-danger-soft enabled:cursor-pointer disabled:cursor-not-allowed!`}
            disabled={removing}
            onClick={async () => {
              if (removing) return;
              const target = confirmRemove;
              setRemoving(true);
              setRemoveError("");
              try {
                if (target.named) await onRemoveProject(target.key);
                else onRemove(target.key);
                onClose();
              } catch {
                setRemoveError(t("sessionList.projectActionFailed"));
              } finally {
                setRemoving(false);
              }
            }}
          >
            <FolderMinus size={14} />
            {t("sessionList.removeProjectButton")}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
