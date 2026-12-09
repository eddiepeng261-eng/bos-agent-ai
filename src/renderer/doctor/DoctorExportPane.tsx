import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Modal } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';
import { useStore } from 'zustand';
import { useTranslation } from 'react-i18next';
import { Check, Download, FolderOpen, ImagePlus, Loader2, RefreshCw, X } from 'lucide-react';
import type { DesktopController } from '../useDesktop';
import { DoctorWorkflowError, DOCTOR_WORKFLOW_LIMITS } from '../../shared/doctor-workflow';
import type { DoctorDetailCategory, DoctorWorkflowCommand } from '../../shared/doctor-workflow';
import { fieldInput } from '../ui';
import { useDoctor } from './context';
import { doctorImageQueryOptions, doctorPreviewQueryOptions, doctorTriageReportQueryOptions } from './workflow-queries';
import { sessionDisplayTitle } from '../../shared/workspace';
import { useSessionDisplayLabels } from '../i18n';
import { DOCTOR_AGENT_UI_ENABLED } from './features';

const categories: readonly DoctorDetailCategory[] = ['user_messages', 'assistant_messages', 'tool_arguments', 'tool_results'];
function localTime(value: number): string {
  const date = new Date(value);
  return new Date(value - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}
export function DoctorExportPane({ desktop }: { desktop: DesktopController }) {
  const { t } = useTranslation();
  const { setView, activeCaseId } = useDoctor();
  const labels = useSessionDisplayLabels();
  const item = useStore(desktop.doctorStore, state => state.cases.find(entry => entry.id === activeCaseId));
  const revision = useStore(desktop.doctorWorkflowStore, state => state.revision);
  const status = useStore(desktop.doctorWorkflowStore, state => state.status);
  const taskCaseId = useStore(desktop.doctorWorkflowStore, state => state.caseId);
  const taskPreview = useStore(desktop.doctorWorkflowStore, state => state.preview);
  const allImages = useStore(desktop.doctorWorkflowStore, state => state.attachments);
  const savedPath = useStore(desktop.doctorWorkflowStore, state => state.savedPath);
  const taskError = useStore(desktop.doctorWorkflowStore, state => state.error);
  const readStatus = useStore(desktop.doctorWorkflowStore, state => state.readStatus);
  const reportRevision = useStore(desktop.doctorAgentStore, state => state.triageReport?.reportId ?? state.generation);
  const reportQuery = useQuery(doctorTriageReportQueryOptions(desktop.doctorAgentReportRead, DOCTOR_AGENT_UI_ENABLED ? activeCaseId : null, reportRevision));
  const report = DOCTOR_AGENT_UI_ENABLED && reportQuery.data?.caseId === activeCaseId && !reportQuery.isError && reportQuery.data.issue === null ? reportQuery.data.report : null;
  const images = taskCaseId === activeCaseId ? allImages : [];
  const preview = taskCaseId === activeCaseId ? taskPreview : null;
  const previewId = preview?.previewId;
  const [includeNote, setIncludeNote] = useState(false);
  const [triageConsentId, setTriageConsentId] = useState<string | null>(null);
  const [includeDetails, setIncludeDetails] = useState(false);
  const [detailSessions, setDetailSessions] = useState<readonly string[]>(item?.target.kind === 'session' ? [item.target.sessionId] : []);
  const [detailCategories, setDetailCategories] = useState<readonly DoctorDetailCategory[]>([]);
  const [from, setFrom] = useState(localTime((item?.createdAt ?? Date.now()) - 5 * 60_000));
  const [to, setTo] = useState(localTime(item?.createdAt ?? Date.now()));
  const [acceptPartial, setAcceptPartial] = useState(false);
  const [viewImage, setViewImage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false);
  const savedNotice = useRef<HTMLDivElement>(null);
  const busy = submitting || status === 'preparing' || status === 'saving' || status === 'uploading';
  const imageQuery = useQuery(doctorImageQueryOptions(desktop.doctorWorkflowRead, activeCaseId ?? '', viewImage));
  const previewQuery = useQuery(doctorPreviewQueryOptions(desktop.doctorWorkflowRead, activeCaseId ?? '', preview?.evidenceId ?? null, preview?.previewId ?? null, preview?.authorizationRevision ?? 0));
  const detailContent = previewQuery.data?.type === 'preview' ? previewQuery.data : null;
  const taskOtherCase = taskCaseId !== null && taskCaseId !== activeCaseId && ['preparing', 'saving'].includes(status);
  const sessionOptions = useMemo(() => desktop.workspace.sessions.map(session => ({ id: session.id, label: sessionDisplayTitle(session, '', labels) })), [desktop.workspace.sessions, labels]);
  type CommandDraft = DoctorWorkflowCommand extends infer C ? C extends DoctorWorkflowCommand ? Omit<C, 'expectedRevision'> : never : never;
  const run = async (command: CommandDraft) => {
    if (inFlight.current) return;
    inFlight.current = true; setSubmitting(true); setError(null);
    try { return await desktop.doctorWorkflowAction({ ...command, expectedRevision: revision } as DoctorWorkflowCommand); }
    catch (cause) { setError(cause instanceof DoctorWorkflowError ? cause.code : 'unavailable'); }
    finally { inFlight.current = false; setSubmitting(false); }
  };
  const cancel = async () => {
    setError(null);
    try { await desktop.doctorWorkflowAction({ action: 'cancel', expectedRevision: revision }); }
    catch (cause) { setError(cause instanceof DoctorWorkflowError ? cause.code : 'unavailable'); }
  };
  const prepare = () => {
    if (!item) return;
    // Selecting materials is the authorization to include those files.
    if (report && triageConsentId === report.reportId && reportQuery.isFetching) { setError('conflict'); return; }
    setAcceptPartial(false);
    void run({ action: 'prepare', caseId: item.id, includeNote, includeTriage: report !== null && triageConsentId === report.reportId, attachmentIds: images.map(image => image.id),
      detailGrant: includeDetails ? { sessionIds: detailSessions, from: new Date(from).getTime(), to: new Date(to).getTime(), categories: detailCategories } : null });
  };
  const importFiles = async (files: readonly File[]) => {
    if (!item || inFlight.current || busy) return;
    if (files.length + images.length > DOCTOR_WORKFLOW_LIMITS.attachments || files.some(file => file.size <= 0 || file.size > DOCTOR_WORKFLOW_LIMITS.attachmentBytes) || images.reduce((sum, file) => sum + file.bytes, 0) + files.reduce((sum, file) => sum + file.size, 0) > DOCTOR_WORKFLOW_LIMITS.attachmentsBytes) { setError('capacity'); return; }
    inFlight.current = true; setSubmitting(true); setError(null);
    let expectedRevision = revision;
    try {
      for (const file of files) {
        const result = await desktop.doctorWorkflowAction({ action: 'addAttachment', caseId: item.id, expectedRevision, bytes: new Uint8Array(await file.arrayBuffer()), name: file.name });
        expectedRevision = result.revision;
      }
    } catch (cause) { setError(cause instanceof DoctorWorkflowError ? cause.code : 'unavailable'); }
    finally { inFlight.current = false; setSubmitting(false); }
  };
  useEffect(() => {
    if (status !== 'saved' || !savedPath || !previewId || !savedNotice.current) return;
    savedNotice.current.focus({ preventScroll: true });
    savedNotice.current.scrollIntoView({ block: 'nearest' });
  }, [status, savedPath, previewId]);
  if (!item) return <div className="doctor-pane"><p className="doctor-error" role="alert">{t('doctor.errors.missing')}</p></div>;
  return <div className="doctor-pane" data-testid="doctor-export-pane">
    <div className="doctor-pane-toolbar">
      <Button variant="ghost" size="sm" isDisabled={busy} onPress={() => { void desktop.refreshDoctorWorkflow(); }}><RefreshCw size={14} aria-hidden="true" />{t('doctor.retry')}</Button>
    </div>
    <p className="doctor-notice">{t('doctor.bundleNotice')}</p>
    {preview && status === 'saved' && savedPath && <div ref={savedNotice} tabIndex={-1} role="status" aria-live="polite" className="doctor-section" data-testid="doctor-export-saved"><div className="doctor-saved-heading"><Check size={20} aria-hidden="true" /><strong>{t('doctor.bundleSaved')}</strong></div><div className="doctor-saved-file"><code className="doctor-storage-path">{savedPath}</code></div><div className="doctor-inline-actions"><Button variant="outline" size="sm" onPress={() => void run({ action: 'reveal' })}><FolderOpen size={15} aria-hidden="true" />{t('doctor.bundleReveal')}</Button></div><p className="doctor-muted">{t('doctor.bundleHandoff')}</p></div>}
    {readStatus !== 'ready' && <p role="alert">{t('doctor.bundleReadUnavailable')}</p>}
    {(error || (taskCaseId === item.id && taskError)) && <p className="doctor-error" role="alert">{t(`doctor.workflowErrors.${error ?? taskError}`)}</p>}
    {taskOtherCase && <p role="status">{t('doctor.bundleOtherTask')}</p>}
    {!preview && !taskOtherCase && <>
      <section className="doctor-section" aria-label={t('doctor.bundleNotePreview')}>
        <label className="doctor-consent"><input type="checkbox" checked={includeNote} disabled={busy || !item.note} onChange={event => setIncludeNote(event.target.checked)} />{t('doctor.bundleIncludeNote')}</label>
        {includeNote && <blockquote className="doctor-content-preview">{item.note}</blockquote>}
      </section>
      {report && <div className="doctor-stack-tight">
        <p className="doctor-muted">{t('doctor.bundleTriageNotice')}</p>
        <pre className="doctor-content-preview" tabIndex={0}>{JSON.stringify(report, null, 2)}</pre>
        <label className="doctor-consent"><input type="checkbox" checked={triageConsentId === report.reportId} disabled={busy || reportQuery.isFetching} onChange={event => setTriageConsentId(event.target.checked ? report.reportId : null)} />{t('doctor.bundleIncludeTriage')}</label>
      </div>}
      {DOCTOR_AGENT_UI_ENABLED && (reportQuery.isError || reportQuery.data?.issue === 'unavailable') && <div className="doctor-stack-tight"><p role="alert">{t('doctor.bundleReadUnavailable')}</p><Button variant="outline" onPress={() => void reportQuery.refetch()}>{t('doctor.retry')}</Button></div>}
      <details className="doctor-disclosure">
        <summary>{t('doctor.bundleMaterials')}</summary>
        <div className="doctor-disclosure-content doctor-stack" onPaste={event => {
          const files = Array.from(event.clipboardData.files);
          if (files.length) { event.preventDefault(); void importFiles(files); }
        }} onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); void importFiles(Array.from(event.dataTransfer.files)); }}>
          <p className="doctor-muted">{t('doctor.bundleImageNotice')}</p>
          <div className="doctor-inline-actions"><Button variant="outline" size="sm" isDisabled={busy || images.length >= 8} onPress={() => void run({ action: 'chooseAttachments', caseId: item.id })}><ImagePlus size={15} aria-hidden="true" />{t('doctor.bundleChooseImages')}</Button></div>
          {images.map((image, index) => <div className="doctor-material-row" key={image.id}>
            <Button variant="ghost" size="sm" isDisabled={busy} onPress={() => setViewImage(image.id)}>{image.name} · {Math.ceil(image.bytes / 1024)} KiB</Button>
            <Button variant="ghost" size="sm" isIconOnly className="doctor-icon-button" aria-label={t('doctor.bundleRemoveImage', { index: index + 1 })} isDisabled={busy} onPress={() => { setViewImage(null); void run({ action: 'removeAttachment', attachmentId: image.id }); }}><X size={15} aria-hidden="true" /></Button>
          </div>)}
          <label className="doctor-consent"><input type="checkbox" checked={includeDetails} disabled={busy} onChange={event => setIncludeDetails(event.target.checked)} />{t('doctor.bundleDetailsConsent')}</label>
          {includeDetails && <div className="doctor-stack">
            <p className="doctor-muted">{t('doctor.bundleDetailsNotice')}</p>
            <fieldset className="doctor-stack-tight"><legend>{t('doctor.bundleSessions')}</legend>
              <div className="doctor-choice-list">
              {sessionOptions.length === 0 && <p className="doctor-muted">{t('doctor.targetMissing')}</p>}
              {sessionOptions.map(session => <label className="doctor-consent" key={session.id}><input type="checkbox" checked={detailSessions.includes(session.id)} disabled={busy || (!detailSessions.includes(session.id) && detailSessions.length >= 4)} onChange={event => setDetailSessions(current => event.target.checked ? [...current, session.id] : current.filter(id => id !== session.id))} />{session.label}</label>)}
              </div>
            </fieldset>
            <div className="doctor-time-range">
              <label>{t('doctor.bundleFrom')}<input className={fieldInput} type="datetime-local" value={from} disabled={busy} onChange={event => setFrom(event.target.value)} /></label>
              <label>{t('doctor.bundleTo')}<input className={fieldInput} type="datetime-local" value={to} disabled={busy} onChange={event => setTo(event.target.value)} /></label>
            </div>
            <fieldset><legend>{t('doctor.bundleCategories')}</legend><div className="doctor-choice-grid">{categories.map(category => <label className="doctor-consent" key={category}><input type="checkbox" checked={detailCategories.includes(category)} disabled={busy} onChange={event => setDetailCategories(current => event.target.checked ? [...current, category] : current.filter(value => value !== category))} />{t(`doctor.detailCategories.${category}`)}</label>)}</div></fieldset>
          </div>}
        </div>
      </details>
      <div className="doctor-actions">
        {(busy || images.length > 0) && <Button variant="ghost" size="sm" onPress={() => void cancel()} data-testid="doctor-cancel-export">{t('doctor.bundleCancel')}</Button>}
        <Button variant="primary" isDisabled={busy || readStatus !== 'ready' || (includeDetails && (!detailSessions.length || !detailCategories.length || !from || !to || new Date(from).getTime() > new Date(to).getTime()))} onPress={prepare} data-testid="doctor-prepare-export">{busy ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : <Download size={15} aria-hidden="true" />}{t('doctor.bundlePrepare')}</Button>
      </div>
    </>}
    {busy && <div role="status" aria-live="polite"><p>{t(status === 'saving' ? 'doctor.bundleSaving' : 'doctor.bundlePreparing')}</p></div>}
    {preview && <>
      <div className="doctor-record-meta"><span>{preview.files.length} {t('doctor.bundleFiles')}</span><span>{Math.ceil(preview.totalBytes / 1024)} KiB ZIP</span></div>
      {previewQuery.isPending ? <p role="status">{t('doctor.bundleLoadingPreview')}</p> : !detailContent || previewQuery.isError ? <div className="doctor-stack-tight"><p role="alert">{t('doctor.bundleReadUnavailable')}</p><Button variant="outline" onPress={() => void previewQuery.refetch()}>{t('doctor.retry')}</Button></div> : <>
        <details className="doctor-disclosure" open={status !== 'saved'}><summary>{t('doctor.bundleSummary')}</summary><pre className="doctor-content-preview" tabIndex={0}>{detailContent.summary}</pre></details>
        {detailContent.note !== null && <details className="doctor-disclosure" open><summary>{t('doctor.bundleNotePreview')}</summary><pre className="doctor-content-preview" tabIndex={0}>{detailContent.note}</pre></details>}
        {detailContent.details !== null && <details className="doctor-disclosure" open><summary>{t('doctor.bundleDetailsPreview')}</summary><pre className="doctor-content-preview" tabIndex={0}>{detailContent.details}</pre></details>}
        {DOCTOR_AGENT_UI_ENABLED && detailContent.triage !== null && <details className="doctor-disclosure" open><summary>{t('doctor.triageReport')}</summary><pre className="doctor-content-preview" tabIndex={0}>{detailContent.triage}</pre></details>}
      </>}
      <details className="doctor-disclosure"><summary>{t('doctor.bundleManifest')}</summary><ul className="doctor-file-list">{preview.files.map(file => <li key={file.path}><code>{file.path}</code><span>{file.bytes} B</span></li>)}</ul></details>
      {preview.attachments.length > 0 && <div className="doctor-stack-tight">{preview.attachments.map((id, index) => <Button key={id} variant="outline" size="sm" onPress={() => setViewImage(id)}>{t('doctor.bundleImage', { index: index + 1 })}</Button>)}</div>}
      {DOCTOR_AGENT_UI_ENABLED && <div className="doctor-inline-actions"><Button variant="outline" isDisabled={busy || !detailContent || previewQuery.isError || readStatus !== 'ready'} onPress={() => setView('triage')}>{t('doctor.triageOpen')}</Button></div>}
      {preview.issues.length > 0 && <>
        <details className="doctor-disclosure"><summary>{t('doctor.bundleMissing', { count: preview.issues.length })}</summary><ul>{preview.issues.map(issue => <li key={issue}>{t(`doctor.issues.${issue}`, { defaultValue: issue })}</li>)}</ul></details>
        <label className="doctor-consent"><input type="checkbox" checked={acceptPartial} disabled={busy} onChange={event => setAcceptPartial(event.target.checked)} />{t('doctor.bundleAcceptPartial')}</label>
      </>}
      <p className="doctor-muted">{t('doctor.bundleReviewNotice')}</p>
      <div className="doctor-actions">
        <Button variant="outline" isDisabled={busy} onPress={() => void cancel()}><RefreshCw size={15} aria-hidden="true" />{t('doctor.bundleRevise')}</Button>
        {(busy || images.length > 0) && <Button variant="ghost" size="sm" onPress={() => void cancel()} data-testid="doctor-cancel-export">{t('doctor.bundleCancel')}</Button>}
        {status !== 'saved' && <Button variant="primary" isDisabled={busy || !detailContent || previewQuery.isError || (preview.issues.length > 0 && !acceptPartial) || readStatus !== 'ready'} onPress={() => void run({ action: 'save', previewId: preview.previewId, acceptPartial })} data-testid="doctor-save-export"><Download size={15} aria-hidden="true" />{t('doctor.bundleSave')}</Button>}
      </div>
    </>}
    <Modal.Root isOpen={viewImage !== null} onOpenChange={open => { if (!open) setViewImage(null); }}>
      <Modal.Backdrop className="doctor-backdrop">
        <Modal.Container className="doctor-container" size="lg">
          <Modal.Dialog className="doctor-dialog doctor-preview-dialog">
            <Modal.Header className="doctor-dialog-header">
              <Modal.Heading className="doctor-dialog-heading">{t('doctor.bundleImagePreview')}</Modal.Heading>
              <Modal.CloseTrigger className="doctor-close doctor-icon-button" aria-label={t('doctor.close')}><X size={16} /></Modal.CloseTrigger>
            </Modal.Header>
            <Modal.Body className="doctor-dialog-body doctor-stack">
              <p className="doctor-muted">{t('doctor.bundleImageNotice')}</p>
              {imageQuery.isPending ? <p role="status">{t('doctor.bundleLoadingPreview')}</p> : imageQuery.data?.type === 'attachment' && !imageQuery.isError ? /^data:image\/(?:png|jpeg|webp|gif);base64,/.test(imageQuery.data.dataUrl) ? <img className="doctor-image-preview" src={imageQuery.data.dataUrl} alt={t('doctor.bundleImagePreview')} /> : /^data:video\/(?:mp4|webm|ogg|quicktime);base64,/.test(imageQuery.data.dataUrl) ? <video className="doctor-image-preview" src={imageQuery.data.dataUrl} controls /> : <p>{t('doctor.quickNoPreview')}</p> : <div className="doctor-stack"><p role="alert">{t('doctor.bundleReadUnavailable')}</p><Button variant="outline" onPress={() => void imageQuery.refetch()}>{t('doctor.retry')}</Button></div>}
            </Modal.Body>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal.Root>
  </div>;
}
