import { FolderOpen, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Modal } from "@heroui/react";
import type { SkillScanView } from "../../shared/skills";
import { SettingsSelect } from "./components/SettingsPrimitives";
import "./SkillImportDialog.css";

export function SkillImportDialog({
  scan,
  scope,
  projectPath,
  mode,
  setMode,
  selected,
  setSelected,
  pending,
  error,
  notice,
  choose,
  importSelected,
  cancel,
  close,
}: {
  scan: SkillScanView;
  scope: "global" | "project";
  projectPath?: string;
  mode: "copy" | "reference";
  setMode(value: "copy" | "reference"): void;
  selected: ReadonlySet<string>;
  setSelected(value: Set<string>): void;
  pending?: "scan" | "import";
  error: string;
  notice: string;
  choose(): void;
  importSelected(): void;
  cancel(): void;
  close(): void;
}) {
  const { t } = useTranslation();
  const busy = pending !== undefined;
  const hasCandidates = scan.candidates.length > 0;
  const isProject = scope === "project";
  const nameCounts = new Map<string, number>();
  for (const { name } of scan.candidates) {
    nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
  }
  return (
    <Modal.Root
      isOpen
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <Modal.Backdrop isDismissable={!busy} isKeyboardDismissDisabled={busy}>
        <Modal.Container
          placement="center"
          scroll="inside"
          className="skills-import-container"
        >
          <Modal.Dialog className="skills-import-dialog">
            <Modal.Header className="skills-import-header">
              <div className="skills-import-heading">
                <Modal.Heading>{t("skills.importLocal")}</Modal.Heading>
                {hasCandidates && (
                  <p
                    className="skills-import-scope"
                    title={isProject ? projectPath : undefined}
                  >
                    {t("skills.resultCount", { count: scan.candidates.length })}
                    {" · "}
                    {t(
                      isProject ? "skills.scopeProject" : "skills.scopeGlobal",
                    )}
                    {isProject &&
                      projectPath &&
                      ` · ${projectPath.split(/[\\/]/).filter(Boolean).at(-1) ?? projectPath}`}
                  </p>
                )}
              </div>
              <button
                type="button"
                className="skills-import-close"
                aria-label={t("skills.closeImport")}
                disabled={busy}
                onClick={close}
              >
                <X size={18} aria-hidden="true" />
              </button>
            </Modal.Header>
            <Modal.Body className="skills-scan-results">
              {error && <p role="alert">{error}</p>}
              {notice && <p role="status">{notice}</p>}
              {scan.warnings.map((warning) => (
                <p role="alert" key={warning}>
                  {warning}
                </p>
              ))}
              {hasCandidates ? (
                <ul className="skills-scan-list">
                  {scan.candidates.map((candidate) => (
                    <li key={candidate.id}>
                      <label
                        className="skills-scan-candidate"
                        title={`${candidate.description}\n${candidate.path}`}
                      >
                        <input
                          type="checkbox"
                          checked={selected.has(candidate.id)}
                          disabled={busy}
                          onChange={(event) => {
                            const next = new Set(selected);
                            if (event.target.checked) next.add(candidate.id);
                            else next.delete(candidate.id);
                            setSelected(next);
                          }}
                        />
                        <span className="skills-scan-candidate-copy">
                          <strong>{candidate.name}</strong>
                          <span>{candidate.description}</span>
                          {(nameCounts.get(candidate.name) ?? 0) > 1 && (
                            <small>{candidate.path}</small>
                          )}
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="skills-scan-empty">{t("skills.scanEmpty")}</p>
              )}
            </Modal.Body>
            <Modal.Footer className="skills-import-footer">
              {hasCandidates && (
                <div className="skills-import-mode-select">
                  <span>{t("skills.importMode")}</span>
                  <SettingsSelect
                    label={t("skills.importMode")}
                    value={mode}
                    disabled={busy}
                    showIcons={false}
                    options={[
                      {
                        id: "copy",
                        label: t("skills.copy"),
                        description: t("skills.copyHint"),
                      },
                      {
                        id: "reference",
                        label: t("skills.reference"),
                        description: t("skills.referenceHint"),
                      },
                    ]}
                    onChange={(value) => {
                      if (value === "copy" || value === "reference")
                        setMode(value);
                    }}
                  />
                </div>
              )}
              <div className="skills-import-actions">
                {pending === "import" ? (
                  <>
                    <span role="status">{t("skills.importing")}</span>
                    <button
                      type="button"
                      className="skills-secondary-button"
                      onClick={cancel}
                    >
                      {t("skills.cancel")}
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className={
                        hasCandidates
                          ? "skills-secondary-button"
                          : "skills-primary-button"
                      }
                      disabled={busy}
                      onClick={choose}
                    >
                      <FolderOpen size={15} aria-hidden="true" />
                      {t("skills.chooseFolder")}
                    </button>
                    {hasCandidates && (
                      <button
                        type="button"
                        className="skills-primary-button"
                        disabled={busy || selected.size === 0}
                        onClick={importSelected}
                      >
                        {selected.size
                          ? t("skills.importSelected", { count: selected.size })
                          : t("skills.importAction")}
                      </button>
                    )}
                  </>
                )}
              </div>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal.Root>
  );
}
