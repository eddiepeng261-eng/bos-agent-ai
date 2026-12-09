import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FocusScope } from "react-aria";
import { useTranslation } from "react-i18next";
import { ProjectFlowIcon } from "../projects/ProjectFlowIcon";
import { btn, btnClose, btnGhost, btnPrimary, fieldInput } from "../ui";
import { projectName } from "../../shared/workspace";
import { formatUserFacingError } from "../../shared/user-error";

export function CreateProjectDialog({
  defaultCwd,
  initialName = "",
  chooseDirectory,
  onCreate,
  onClose,
}: {
  defaultCwd: string | null;
  initialName?: string;
  chooseDirectory: () => Promise<string | null>;
  onCreate: (name: string, cwd: string | null) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(initialName);
  const [folder, setFolder] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [error, setError] = useState("");
  const mounted = useRef(false);
  const submitting = useRef(false);
  const choosingRef = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const close = () => {
    if (submitting.current) return;
    // Native directory selection cannot be cancelled through IPC. Ignore its
    // eventual reply after dismissal rather than affecting a later dialog.
    mounted.current = false;
    onClose();
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      if (!submitting.current) {
        mounted.current = false;
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const addFolder = async () => {
    if (choosingRef.current || submitting.current) return;
    choosingRef.current = true;
    setChoosing(true);
    setError("");
    try {
      const chosen = await chooseDirectory();
      if (mounted.current && chosen) setFolder(chosen);
    } catch (caught) {
      if (mounted.current)
        setError(formatUserFacingError(caught, (key) => t(key)));
    } finally {
      choosingRef.current = false;
      if (mounted.current) setChoosing(false);
    }
  };
  const submit = async () => {
    if (submitting.current || choosingRef.current) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      await onCreate(name, folder);
      if (mounted.current) onClose();
    } catch (caught) {
      if (mounted.current)
        setError(formatUserFacingError(caught, (key) => t(key)));
    } finally {
      submitting.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const hint = folder
    ? name.trim()
      ? t("createProject.hintWithFolder")
      : t("createProject.hintNameOnlyWithFolder")
    : name.trim()
      ? t("createProject.hintNoFolder")
      : defaultCwd
        ? t("createProject.hintDefaultCwd", { name: projectName(defaultCwd) })
        : t("createProject.hintRequired");
  return createPortal(
    <div
      className="cube-modal-backdrop create-project-backdrop fixed inset-0 z-[300] grid place-items-center p-4 backdrop-blur-[2px]"
      onClick={close}
    >
      <FocusScope contain restoreFocus autoFocus>
        <form
          role="dialog"
          aria-modal="true"
          aria-labelledby="create-project-title"
          aria-busy={busy}
          data-testid="create-project-dialog"
          className="create-project-dialog"
          onClick={(event) => event.stopPropagation()}
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <h3 id="create-project-title">{t("createProject.create")}</h3>
          {!busy && (
            <button
              type="button"
              className={`${btnClose} create-project-close`}
              onClick={close}
              aria-label={t("createProject.close")}
            >
              <ProjectFlowIcon name="dialog-close" />
            </button>
          )}
          <div className="create-project-fields">
            <input
              className={fieldInput}
              value={name}
              autoFocus
              maxLength={120}
              placeholder={t("createProject.namePlaceholder")}
              aria-label={t("createProject.nameLabel")}
              aria-describedby="create-project-hint"
              disabled={busy}
              onChange={(event) => setName(event.target.value)}
            />
            <div className="create-project-source">
              <p id="create-project-source-label">
                {t("createProject.sourceFolder")}
              </p>
              <div
                className="create-project-card"
                data-selected={Boolean(folder)}
                role="group"
                aria-labelledby="create-project-source-label"
              >
                {folder ? (
                  <>
                    <div className="create-project-chosen">
                      <span className="create-project-folder-slot">
                        <ProjectFlowIcon name="source-folder" />
                      </span>
                      <span className="create-project-folder-label">
                        <strong>{projectName(folder)}</strong>
                        <span title={folder}>{folder}</span>
                      </span>
                    </div>
                    <button
                      type="button"
                      className={`${btnClose} create-project-remove`}
                      onClick={() => setFolder(null)}
                      disabled={busy}
                      aria-label={t("createProject.removeFolderAria")}
                    >
                      <ProjectFlowIcon name="dialog-close" />
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className={`${btn} ${btnGhost}`}
                      onClick={() => void addFolder()}
                      disabled={busy || choosing}
                    >
                      {t("createProject.addFolderOnThisComputer")}
                      <ProjectFlowIcon
                        name={
                          busy ? "source-chevron-disabled" : "source-chevron"
                        }
                      />
                    </button>
                    <button
                      type="button"
                      className={btn}
                      onClick={() => void addFolder()}
                      disabled={busy || choosing}
                    >
                      <ProjectFlowIcon
                        name={busy ? "source-add-disabled" : "source-add"}
                      />
                      {t("createProject.add")}
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
          <p className="sr-only" id="create-project-hint">
            {hint}
          </p>
          {error && (
            <p className="create-project-error" role="alert">
              {error}
            </p>
          )}
          <div className="create-project-footer">
            <button
              type="button"
              className={`${btn} ${btnGhost}`}
              onClick={close}
              disabled={busy}
            >
              {t("createProject.cancel")}
            </button>
            <button
              type="submit"
              className={`${btnPrimary} create-project-submit`}
              disabled={busy || choosing}
            >
              {busy && <ProjectFlowIcon name="submitting" />}
              {busy ? t("createProject.creating") : t("createProject.create")}
            </button>
          </div>
        </form>
      </FocusScope>
    </div>,
    document.body,
  );
}
