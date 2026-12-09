import { useRef, useState } from "react";
import { Modal } from "@heroui/react";
import { useTranslation } from "react-i18next";
import { projectName } from "../../shared/workspace";
import { type ProjectEditTarget } from "./edit-project";
import closeIcon from "../assets/project-editor/close.svg";
import folderIcon from "../assets/project-editor/folder.svg";
import "./EditProjectDialog.css";

function ProjectIcon({ kind }: { kind: "close" | "folder" }) {
  return (
    <img
      className="edit-project-icon"
      src={kind === "close" ? closeIcon : folderIcon}
      alt=""
      aria-hidden="true"
    />
  );
}

export function EditProjectDialog({
  initial,
  chooseDirectory,
  onSave,
  onRemove,
  onClose,
}: {
  initial: ProjectEditTarget;
  chooseDirectory: () => Promise<string | null>;
  onSave: (
    name: string,
    cwd: string | null,
    folders: readonly string[],
  ) => Promise<void | false>;
  onRemove: () => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(initial.name);
  const [cwd, setCwd] = useState(initial.cwd);
  const [folders, setFolders] = useState<readonly string[]>(
    initial.sourceFolders ?? (initial.cwd ? [initial.cwd] : []),
  );
  const [busy, setBusy] = useState(false);
  const [savePending, setSavePending] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const invalid = !name.trim();
  const run = async (
    operation: () => Promise<void | false>,
    close: boolean,
    saving = true,
  ) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setSavePending(saving);
    setError("");
    try {
      const saved = await operation();
      if (close && saved !== false) onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      lock.current = false;
      setBusy(false);
      setSavePending(false);
    }
  };
  const choose = () =>
    run(
      async () => {
        const chosen = await chooseDirectory();
        if (chosen) {
          setFolders((current) =>
            current.includes(chosen) ? current : [...current, chosen],
          );
          if (!cwd) setCwd(chosen);
        }
      },
      false,
      false,
    );
  return (
    <Modal.Root
      isOpen
      onOpenChange={(open) => {
        if (!open && !lock.current) onClose();
      }}
    >
      <Modal.Backdrop
        isDismissable={!busy}
        className="z-[300] bg-backdrop backdrop-blur-[2px]"
      >
        <Modal.Container size="lg" className="edit-project-container">
          <Modal.Dialog
            data-testid="edit-project-dialog"
            className="edit-project-dialog"
          >
            <Modal.Header className="edit-project-header">
              <Modal.Heading className="edit-project-heading">
                {t(
                  confirmRemove
                    ? "editProject.removeTitle"
                    : "editProject.title",
                )}
              </Modal.Heading>
              <button
                type="button"
                onClick={onClose}
                disabled={busy}
                aria-label={t("createProject.close")}
                className="edit-project-icon-button"
              >
                <ProjectIcon kind="close" />
              </button>
            </Modal.Header>
            <Modal.Body className="edit-project-body">
              {confirmRemove ? (
                <p className="m-0 text-[14px] leading-6 text-muted">
                  {t("editProject.removeDescription")}
                </p>
              ) : (
                <>
                  <label className="edit-project-field">
                    <span>{t("createProject.nameLabel")}</span>
                    <input
                      aria-label={t("createProject.nameLabel")}
                      data-testid="edit-project-name"
                      value={name}
                      maxLength={120}
                      disabled={busy}
                      onChange={(event) => setName(event.target.value)}
                      className="edit-project-input"
                      onKeyDown={(event) => {
                        if (
                          event.key === "Enter" &&
                          !event.nativeEvent.isComposing &&
                          !invalid
                        )
                          void run(() => onSave(name, cwd, folders), true);
                      }}
                    />
                  </label>
                  <div className="edit-project-sources">
                    <p className="edit-project-label">
                      {t("editProject.sourceFolders")}
                    </p>
                    <div className="edit-project-folder-list">
                      {folders.map((folder) => (
                        <div
                          key={folder}
                          className="edit-project-folder"
                          data-testid="edit-project-folder"
                          data-path={folder}
                        >
                          <ProjectIcon kind="folder" />
                          <span
                            className="edit-project-folder-name"
                            title={folder}
                            data-testid="edit-project-path"
                          >
                            {projectName(folder)}
                          </span>
                          {folders.length > 1 &&
                            (folder === cwd ? (
                              <span
                                data-testid="edit-project-primary"
                                aria-pressed="true"
                                className="edit-project-primary"
                              >
                                {t("editProject.primary")}
                              </span>
                            ) : (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => setCwd(folder)}
                                data-testid="edit-project-primary"
                                aria-pressed="false"
                                className="edit-project-primary edit-project-primary-choice"
                              >
                                {t("editProject.makePrimary")}
                              </button>
                            ))}
                          <button
                            type="button"
                            aria-label={t("editProject.removeFolder", {
                              name: projectName(folder),
                            })}
                            disabled={busy}
                            onClick={() => {
                              const remaining = folders.filter(
                                (path) => path !== folder,
                              );
                              setFolders(remaining);
                              if (cwd === folder) setCwd(remaining[0] ?? null);
                              setError("");
                            }}
                            className="edit-project-icon-button"
                          >
                            <ProjectIcon kind="close" />
                          </button>
                        </div>
                      ))}
                      <button
                        type="button"
                        disabled={busy || folders.length >= 32}
                        onClick={() => void choose()}
                        data-testid="edit-project-choose-folder"
                        className="edit-project-add-folder"
                      >
                        <ProjectIcon kind="folder" />
                        {t("editProject.addFolder")}
                      </button>
                    </div>
                  </div>
                </>
              )}
              {error && (
                <p
                  role="alert"
                  className="mb-0 mt-3 text-[13px] leading-5 text-danger"
                >
                  {error}
                </p>
              )}
            </Modal.Body>
            <Modal.Footer className="edit-project-footer">
              {!confirmRemove && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setConfirmRemove(true);
                    setError("");
                  }}
                  className="edit-project-button edit-project-remove"
                >
                  {t("editProject.remove")}
                </button>
              )}
              <div className="edit-project-actions">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    if (confirmRemove) {
                      setConfirmRemove(false);
                      setError("");
                    } else onClose();
                  }}
                  className="edit-project-button edit-project-cancel"
                >
                  {t("createProject.cancel")}
                </button>
                <button
                  type="button"
                  data-testid="edit-project-save"
                  disabled={busy || (!confirmRemove && invalid)}
                  onClick={() =>
                    void run(
                      confirmRemove
                        ? onRemove
                        : () => onSave(name, cwd, folders),
                      true,
                    )
                  }
                  className={`edit-project-button ${confirmRemove ? "edit-project-confirm-remove" : "edit-project-save"}`}
                >
                  {t(
                    savePending
                      ? "editProject.saving"
                      : confirmRemove
                        ? "editProject.confirmRemove"
                        : "editProject.save",
                  )}
                </button>
              </div>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal.Root>
  );
}
