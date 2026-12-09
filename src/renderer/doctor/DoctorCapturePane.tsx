import { RecentFailures } from "./RecentFailures";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@heroui/react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { AlertCircle, Check, Download, File, FilePlus2, FolderOpen, Loader2, RefreshCw, ShieldCheck, X } from "lucide-react";
import type { DesktopController } from "../useDesktop";
import { DOCTOR_LIMITS } from "../../shared/doctor";
import { DoctorWorkflowError } from "../../shared/doctor-workflow";
import { fieldInput } from "../ui";
import { SettingsSelect } from "../settings/components/SettingsPrimitives";
import { useDoctor } from "./context";
import { sessionDisplayTitle } from "../../shared/workspace";
import { useSessionDisplayLabels } from "../i18n";

export function DoctorCapturePane({ desktop }: { desktop: DesktopController }) {
  const { t } = useTranslation();
  const sessionLabels = useSessionDisplayLabels();
  const noteInputId = useId(), noteHintId = useId(), fileInputId = useId();
  const { noteDraft, setNoteDraft, selectedTarget, setSelectedTarget, captureError, setCaptureError,
    isOpen, closeDoctor, view, activeCaseId, files, addFiles, removeFile, submitting, submit, saveCancelled,
    includesSessionHistory, setIncludesSessionHistory } = useDoctor();
  const { doctorStore, refreshDoctorSnapshot, workspace } = desktop;
  const capturing = useStore(doctorStore, state => state.capturing);
  const readStatus = useStore(doctorStore, state => state.readStatus);
  const workflowReadStatus = useStore(desktop.doctorWorkflowStore, state => state.readStatus);
  const savedPath = useStore(desktop.doctorWorkflowStore, state => state.caseId === activeCaseId && state.status === "saved" ? state.savedPath : null);
  const issues = useStore(desktop.doctorWorkflowStore, state => state.caseId === activeCaseId ? state.preview?.issues : undefined);
  const busy = capturing || submitting;
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  useLayoutEffect(() => { if (isOpen && view === "capture" && !busy) noteRef.current?.focus(); }, [isOpen, view, busy]);
  const candidateSessions = useMemo(() => workspace.sessions.map(session => ({ id: session.id, title: sessionDisplayTitle(session, "", sessionLabels) })), [workspace.sessions, sessionLabels]);
  const targetMissing = selectedTarget.kind === "session" && !candidateSessions.some(session => session.id === selectedTarget.sessionId);
  const targetOptions = [
    { id: "application", label: t("doctor.targetApplication") },
    ...(targetMissing && selectedTarget.kind === "session" ? [{ id: selectedTarget.sessionId, label: t("doctor.targetMissing"), disabled: true }] : []),
    ...candidateSessions.map(session => ({ id: session.id, label: t("doctor.targetSession", { title: session.title }) })),
  ];
  if (view === "result") return <div className="doctor-pane doctor-result" data-testid="doctor-result">
    {savedPath ? <>
      <div className="doctor-result-summary">
        <div className="doctor-result-icon"><Check size={28} aria-hidden="true" /></div>
        <div className="doctor-saved-heading" role="status" data-testid="doctor-export-saved"><h2>{t("doctor.bundleSaved")}</h2></div>
        <p className="doctor-muted">{t("doctor.quickHandoff")}</p>
      </div>
      <div className="doctor-saved-file"><File size={20} aria-hidden="true" /><code className="doctor-storage-path">{savedPath}</code></div>
      {issues?.includes("diagnostic_capacity_fallback_24h") && <p className="doctor-notice">{t("doctor.quickWindowFallback")}</p>}
      {issues && issues.length > 0 && <p className="doctor-notice">{t("doctor.quickGaps", { count: issues.length })}</p>}
      <div className="doctor-actions">
        <Button variant="outline" onPress={() => { void desktop.doctorWorkflowAction({ action: "reveal", expectedRevision: desktop.doctorWorkflowStore.getState().revision }).catch(cause => setCaptureError(cause instanceof DoctorWorkflowError ? cause.code : "unavailable")); }}><FolderOpen size={15} aria-hidden="true" />{t("doctor.bundleReveal")}</Button>
        <Button variant="primary" onPress={closeDoctor}>{t("doctor.done")}</Button>
      </div>
    </> : <p role="alert">{t("doctor.quickNotSaved")}</p>}
    {captureError && <p className="doctor-error" role="alert">{t(`doctor.workflowErrors.${captureError}`, { defaultValue: t("doctor.errors.unavailable") })}</p>}
  </div>;
  return <div className="doctor-pane">
    <RecentFailures />
    {(readStatus === "error" || readStatus === "unavailable" || workflowReadStatus === "error") && <div className="doctor-error" role="alert">
      <AlertCircle size={17} aria-hidden="true" /><p>{t("doctor.statusUnavailable")}</p>
      <Button variant="ghost" size="sm" onPress={() => { void refreshDoctorSnapshot(); void desktop.refreshDoctorWorkflow(); }}><RefreshCw size={14} aria-hidden="true" />{t("doctor.retry")}</Button>
    </div>}
    <form className={`doctor-form${dragging ? " doctor-form-dragging" : ""}`} onSubmit={event => { event.preventDefault(); if (!busy && !targetMissing && readStatus === "ready" && workflowReadStatus === "ready") void submit(); }}
      onDragOver={event => { if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); setDragging(true); } }}
      onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
      onDrop={event => { event.preventDefault(); setDragging(false); addFiles(Array.from(event.dataTransfer.files)); }}
      onPaste={event => { const pasted = Array.from(event.clipboardData.files); if (pasted.length) { event.preventDefault(); addFiles(pasted); } }}>
      <div className="doctor-field">
        <div className="doctor-field-heading"><label htmlFor={noteInputId}>{t("doctor.noteLabel")}</label>
          <span className="doctor-character-count">{noteDraft.length.toLocaleString()} / {DOCTOR_LIMITS.noteCharacters.toLocaleString()}</span>
        </div>
        <textarea ref={noteRef} id={noteInputId} data-testid="doctor-note" className={`${fieldInput} doctor-note-input`} autoFocus rows={7} value={noteDraft}
          maxLength={DOCTOR_LIMITS.noteCharacters} disabled={busy} aria-describedby={noteHintId} aria-invalid={captureError === "sensitive_note"}
          placeholder={t("doctor.notePlaceholder")} onChange={event => { setNoteDraft(event.target.value); setCaptureError(null); }} />
      </div>
      <div className="doctor-field">
        <label htmlFor={fileInputId}>{t("doctor.quickAttachments")}</label>
        <input ref={fileInput} id={fileInputId} type="file" multiple tabIndex={-1} className="doctor-file-input" disabled={busy} onChange={event => { addFiles(Array.from(event.target.files ?? [])); event.target.value = ""; }} />
        <Button type="button" className="doctor-add-file" variant="outline" isDisabled={busy || files.length >= 8} onPress={() => fileInput.current?.click()}>
          <FilePlus2 size={22} aria-hidden="true" />
          <span className="doctor-upload-copy"><span>{t("doctor.quickAddFiles")}</span><span className="doctor-attachment-hint">{t("doctor.quickFilesHint")}</span></span>
        </Button>
        {files.length > 0 && <ul className="doctor-draft-files">{files.map((file, index) => <li key={`${index}-${file.name}`}>
          <File size={18} aria-hidden="true" />
          <span className="doctor-draft-file-name" title={file.name}>{file.name}</span><span className="doctor-muted">{Math.ceil(file.size / 1024)} KiB</span>
          <Button type="button" variant="ghost" size="sm" isIconOnly className="doctor-icon-button" isDisabled={busy} aria-label={t("doctor.quickRemoveFile", { name: file.name })} onPress={() => removeFile(file)}><X size={15} aria-hidden="true" /></Button>
        </li>)}</ul>}
      </div>
      <details className="doctor-disclosure doctor-scope" open={targetMissing || undefined}><summary>{t("doctor.targetLabel")}<span className="doctor-disclosure-value">{targetOptions.find(option => option.id === (selectedTarget.kind === "application" ? "application" : selectedTarget.sessionId))?.label}</span></summary><div className="doctor-disclosure-content">
        <div className="doctor-field">
          <SettingsSelect label={t("doctor.targetLabel")} value={selectedTarget.kind === "application" ? "application" : selectedTarget.sessionId} options={targetOptions} disabled={busy} testId="doctor-target"
            onChange={value => { setSelectedTarget(value === "application" ? { kind: "application" } : { kind: "session", sessionId: value }); setCaptureError(null); }} />
          {targetMissing && <div className="doctor-field-error" role="alert"><p>{t("doctor.targetMissing")}</p>
            <Button type="button" variant="outline" isDisabled={busy} data-testid="doctor-use-application"
              onPress={() => { setSelectedTarget({ kind: "application" }); setCaptureError(null); }}>{t("doctor.withoutSession")}</Button>
          </div>}
        </div>
      </div></details>
      {selectedTarget.kind === "session" && <label className="doctor-history-consent">
        <input type="checkbox" data-testid="doctor-include-session-history" checked={includesSessionHistory} disabled={busy}
          onChange={event => setIncludesSessionHistory(event.target.checked)} />
        <span>{t("doctor.includeSessionHistory")}</span>
      </label>}
      {captureError && <div className="doctor-error" role="alert" data-doctor-error={captureError}><AlertCircle size={17} aria-hidden="true" /><div>
        <p>{t(captureError === "attachment_selection_capacity" ? "doctor.quickCapacity" : `doctor.workflowErrors.${captureError}`, { defaultValue: t(`doctor.errors.${captureError}`, { defaultValue: t("doctor.errors.unavailable") }) })}</p>
        {captureError === "sensitive_note" && <p>{t("doctor.sensitiveNoteRecovery")}</p>}
      </div></div>}
      {saveCancelled && <p role="status" className="doctor-muted" data-testid="doctor-save-cancelled">{t("doctor.quickNotSaved")}</p>}
      <div className="doctor-actions"><p className="doctor-privacy" id={noteHintId}><ShieldCheck size={16} aria-hidden="true" /><span>{t("doctor.quickPrivacy")}</span></p>
        <Button type="submit" variant="primary" data-testid="doctor-save-local" isDisabled={busy || targetMissing || readStatus !== "ready" || workflowReadStatus !== "ready"}>
          {busy ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <Download size={16} aria-hidden="true" />}{t(busy ? "doctor.bundlePreparing" : "doctor.quickGenerate")}
        </Button>
      </div>
    </form>
  </div>;
}
