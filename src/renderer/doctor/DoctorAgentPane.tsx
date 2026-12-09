import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@heroui/react';
import { Bot, Loader2, RefreshCw, Square } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import { useQueries, useQuery } from '@tanstack/react-query';
import type { DesktopController } from '../useDesktop';
import { SettingsSelect } from '../settings/components/SettingsPrimitives';
import { fieldInput } from '../ui';
import { DoctorWorkflowError } from '../../shared/doctor-workflow';
import { DEFAULT_DOCTOR_AGENT_BUDGET } from '../../shared/doctor-agent';
import type { OmpProviderId } from '../../shared/omp-connections';
import { useDoctor } from './context';

import { doctorImageQueryOptions, doctorPreviewQueryOptions, doctorTriageReportQueryOptions } from './workflow-queries';
export function DoctorAgentPane({ desktop }: { desktop: DesktopController }) {
  const { t } = useTranslation();
  const auth = useStore(desktop.authStore, state => state);
  const { activeCaseId, setView } = useDoctor();
  const taskId = useStore(desktop.doctorAgentStore, state => state.taskId);
  const generation = useStore(desktop.doctorAgentStore, state => state.generation);
  const status = useStore(desktop.doctorAgentStore, state => state.status);
  const grant = useStore(desktop.doctorAgentStore, state => state.grant);
  const reportRevision = useStore(desktop.doctorAgentStore, state => state.triageReport?.reportId ?? state.generation);
  const reportQuery = useQuery(doctorTriageReportQueryOptions(desktop.doctorAgentReportRead, activeCaseId, reportRevision));
  const report = reportQuery.data?.caseId === activeCaseId && !reportQuery.isError && reportQuery.data.issue === null ? reportQuery.data.report : null;
  const taskError = useStore(desktop.doctorAgentStore, state => state.error);
  const unsupported = useStore(desktop.doctorAgentStore, state => state.unsupportedReason);
  const diskUsage = useStore(desktop.doctorAgentStore, state => state.diskUsage);
  const readStatus = useStore(desktop.doctorAgentStore, state => state.readStatus);
  const preview = useStore(desktop.doctorWorkflowStore, state => state.preview?.caseId === activeCaseId ? state.preview : null);
  const [modelKey, setModelKey] = useState('');
  const [payer, setPayer] = useState('');
  const [requests, setRequests] = useState(String(DEFAULT_DOCTOR_AGENT_BUDGET.maxRequests));
  const [inputKiB, setInputKiB] = useState(String(DEFAULT_DOCTOR_AGENT_BUDGET.maxInputBytes / 1024));
  const [seconds, setSeconds] = useState(String(DEFAULT_DOCTOR_AGENT_BUDGET.deadlineMs / 1000));
  const [consent, setConsent] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preparedDraft, setPreparedDraft] = useState<{ key: string; auth: typeof auth; grantId: string } | null>(null);
  const [loadedImages, setLoadedImages] = useState<readonly string[]>([]);
  const pending = useRef(false);
  const modelOptions = useMemo(() => [{ id: '', label: t('doctor.triageChooseModel') }, ...(desktop.config?.models ?? []).map(model => ({
    id: JSON.stringify([model.provider, model.id]), label: `${model.providerLabel ?? model.provider} / ${model.name}`,
  }))], [desktop.config?.models, t]);
  const selection = useMemo(() => {
    try { const [provider, modelId] = JSON.parse(modelKey) as [string, string]; return { provider, modelId }; }
    catch { return null; }
  }, [modelKey]);
  const ownsTask = grant?.caseId === activeCaseId;
  const ownsReport = report?.caseId === activeCaseId;
  const running = status === 'running';
  const busy = running || submitting;
  const draftKey = JSON.stringify([modelKey, payer, requests, inputKiB, seconds, preview?.previewId, preview?.authorizationRevision,
    desktop.config?.models.find(model => model.provider === selection?.provider && model.id === selection?.modelId)]);
  useLayoutEffect(() => {
    setConsent(false);
    setPreparedDraft(null);
  }, [auth, draftKey]);
  const preparedHere = ownsTask && status === 'awaiting_consent' && grant.evidenceId === preview?.evidenceId &&
    preparedDraft?.key === draftKey && preparedDraft.auth === auth && preparedDraft.grantId === grant.grantId;
  const invalidateConsent = () => { setConsent(false); setPreparedDraft(null); };
  const validBudget = Number.isInteger(Number(requests)) && Number(requests) >= 1 && Number(requests) <= 20 &&
    Number.isInteger(Number(inputKiB) * 1024) && Number(inputKiB) >= 1 && Number(inputKiB) <= 10240 &&
    Number.isInteger(Number(seconds) * 1000) && Number(seconds) >= 5 && Number(seconds) <= 900;
  const previewQuery = useQuery(doctorPreviewQueryOptions(desktop.doctorWorkflowRead, activeCaseId ?? '', preview?.evidenceId ?? null, preview?.previewId ?? null, preview?.authorizationRevision ?? 0));
  const contents = previewQuery.data?.type === 'preview' && !previewQuery.isError ? previewQuery.data : null;
  const imageQueries = useQueries({ queries: (preview?.attachments ?? []).map(id => doctorImageQueryOptions(desktop.doctorWorkflowRead, activeCaseId ?? '', id)) });
  const imagesReady = imageQueries.every((query, index) => query.data?.type === 'attachment' && !query.isError && loadedImages.includes(preview?.attachments[index] ?? ''));
  const run = async (command: Parameters<typeof desktop.doctorAgentAction>[0]) => {
    if (pending.current) return;
    pending.current = true; setSubmitting(true); setError(null);
    try { return await desktop.doctorAgentAction(command); }
    catch (cause) { setError(cause instanceof DoctorWorkflowError ? cause.code : 'unavailable'); }
    finally { pending.current = false; setSubmitting(false); }
  };
  const prepare = () => {
    if (!preview || !selection || !['personal', 'approved_team'].includes(payer)) return;
    const model = desktop.config?.models.find(model => model.provider === selection.provider && model.id === selection.modelId);
    if (!model) { setError('missing'); return; }
    invalidateConsent();
    const key = draftKey, capturedAuth = auth;
    void run({ action: 'prepare', expectedTaskId: taskId, expectedGeneration: generation,
      previewId: preview.previewId, authorizationRevision: preview.authorizationRevision,
      modelSelection: { provider: model.provider as OmpProviderId, modelId: model.id },
      payer: payer as 'personal' | 'approved_team',
      budget: { maxRequests: Number(requests), maxInputBytes: Number(inputKiB) * 1024, deadlineMs: Number(seconds) * 1000 },
    }).then(result => {
      if (result?.grant) setPreparedDraft({ key, auth: capturedAuth, grantId: result.grant.grantId });
    });
  };
  return <div className="doctor-pane" data-testid="doctor-agent-pane">
    <div className="doctor-pane-toolbar"><Button variant="ghost" size="sm" isDisabled={submitting} onPress={() => { void desktop.refreshDoctorAgent(); void reportQuery.refetch(); }}><RefreshCw size={14} aria-hidden="true" />{t('doctor.retry')}</Button></div>
    <p className="doctor-notice">{t('doctor.triageNotice')}</p>
    {readStatus !== 'ready' && <p role="alert">{t('doctor.bundleReadUnavailable')}</p>}
    {(reportQuery.isError || reportQuery.data?.issue === 'unavailable') && <p role="alert">{t('doctor.bundleReadUnavailable')}</p>}
    {error && <p className="doctor-error" role="alert">{t(`doctor.workflowErrors.${error}`)}</p>}
    {unsupported && <p className="doctor-error" role="alert">{t('doctor.triageUnsupported')}</p>}
    {taskError && ownsTask && <p className="doctor-error" role="alert">{t('doctor.triageFailed')} <span>{taskError}</span></p>}
    {!preview && !running && <div className="doctor-stack"><p>{t('doctor.triageNeedsPreview')}</p><Button variant="outline" onPress={() => setView('export')}>{t('doctor.bundleOpen')}</Button></div>}
    {preview && !running && <div className="doctor-section">
      <div className="doctor-form-grid">
        <div className="doctor-field">
          <span className="doctor-field-label">{t('doctor.triageModel')}</span>
          <SettingsSelect label={t('doctor.triageModel')} value={modelKey} options={modelOptions} disabled={submitting} onChange={value => { setModelKey(value); invalidateConsent(); }} />
        </div>
        <div className="doctor-field">
          <span className="doctor-field-label">{t('doctor.triagePayer')}</span>
          <SettingsSelect label={t('doctor.triagePayer')} value={payer} disabled={submitting} options={[
            { id: '', label: t('doctor.triageChoosePayer') }, { id: 'personal', label: t('doctor.triagePersonal') }, { id: 'approved_team', label: t('doctor.triageTeam') },
          ]} onChange={value => { setPayer(value); invalidateConsent(); }} />
        </div>
      </div>
      <fieldset><legend>{t('doctor.triageBudget')}</legend>
        <div className="doctor-time-range doctor-budget-grid">
          <label>{t('doctor.triageCalls')}<input className={fieldInput} type="number" min="1" max="20" value={requests} disabled={submitting} onChange={event => { setRequests(event.target.value); invalidateConsent(); }} /></label>
          <label>{t('doctor.triageInput')}<input className={fieldInput} type="number" min="1" max="10240" value={inputKiB} disabled={submitting} onChange={event => { setInputKiB(event.target.value); invalidateConsent(); }} /></label>
          <label>{t('doctor.triageTime')}<input className={fieldInput} type="number" min="5" max="900" value={seconds} disabled={submitting} onChange={event => { setSeconds(event.target.value); invalidateConsent(); }} /></label>
        </div>
      </fieldset>
      <div className="doctor-inline-actions doctor-inline-actions-end"><Button variant="outline" isDisabled={submitting || !selection || !payer || !validBudget || readStatus !== 'ready'} onPress={prepare}><Bot size={15} aria-hidden="true" />{t('doctor.triagePrepare')}</Button></div>
    </div>}
    {preparedHere && <div className="doctor-section">
      <dl className="doctor-technical-facts">
        <div><dt>{t('doctor.triageRecipient')}</dt><dd>{grant.recipient}</dd></div>
        <div><dt>{t('doctor.triageModel')}</dt><dd>{grant.modelSelection.provider} / {grant.modelSelection.modelId}</dd></div>
        <div><dt>{t('doctor.triagePayer')}</dt><dd>{t(grant.payer === 'personal' ? 'doctor.triagePersonal' : 'doctor.triageTeam')} · {grant.accountDescription}</dd></div>
        <div><dt>{t('doctor.evidenceId')}</dt><dd>{grant.evidenceId}</dd></div>
        <div><dt>{t('doctor.triageBudget')}</dt><dd>{grant.budget.maxRequests} / {grant.budget.maxInputBytes} B / {grant.budget.deadlineMs / 1000} s</dd></div>
      </dl>
      <p>{t('doctor.triageDataScope', { note: preview?.includeNote ? t('doctor.triageIncluded') : t('doctor.triageExcluded'), details: preview?.detailGrant ? t('doctor.triageIncluded') : t('doctor.triageExcluded'), images: preview?.attachments.length ?? 0 })}</p>
      {!contents ? <div className="doctor-stack-tight"><p role={previewQuery.isPending ? 'status' : 'alert'}>{t(previewQuery.isPending ? 'doctor.bundleLoadingPreview' : 'doctor.bundleReadUnavailable')}</p><Button variant="outline" onPress={() => void previewQuery.refetch()}>{t('doctor.retry')}</Button></div> : <div className="doctor-stack-tight">
        <pre className="doctor-content-preview" tabIndex={0}>{contents.summary}</pre>
        {contents.note !== null && <pre className="doctor-content-preview" tabIndex={0}>{contents.note}</pre>}
        {contents.details !== null && <pre className="doctor-content-preview" tabIndex={0}>{contents.details}</pre>}
        {contents.triage !== null && <pre className="doctor-content-preview" tabIndex={0}>{contents.triage}</pre>}
      </div>}
      {imageQueries.length > 0 && <div className="doctor-stack-tight"><p className="doctor-muted">{t('doctor.bundleImageNotice')}</p>{imageQueries.map((query, index) => <div key={preview?.attachments[index]}>
        {query.data?.type === 'attachment' && !query.isError ? /^data:image\/(?:png|jpeg|webp|gif);base64,/.test(query.data.dataUrl) ? <img className="doctor-image-preview" src={query.data.dataUrl} alt={t('doctor.bundleImage', { index: index + 1 })} onLoad={() => { const id = preview?.attachments[index]; if (id) setLoadedImages(current => current.includes(id) ? current : [...current, id]); }} onError={() => { setError('unavailable'); const id = preview?.attachments[index]; setLoadedImages(current => current.filter(value => value !== id)); }} /> : <p role="alert">{t('doctor.workflowErrors.unsupported')}</p> : <><p role={query.isPending ? 'status' : 'alert'}>{t(query.isPending ? 'doctor.bundleLoadingPreview' : 'doctor.bundleReadUnavailable')}</p><Button variant="outline" onPress={() => void query.refetch()}>{t('doctor.retry')}</Button></>}
      </div>)}</div>}
      <p className="doctor-muted">{t('doctor.triageIsolation')}</p>
      <label className="doctor-consent"><input type="checkbox" checked={consent} disabled={submitting} onChange={event => setConsent(event.target.checked)} />{t('doctor.triageConsent')}</label>
    </div>}
    {(running || status === 'awaiting_consent') && taskId && <div className="doctor-stack">
      <p role="status" aria-live="polite">{t(running ? 'doctor.triageRunning' : 'doctor.triageAwaitingConsent')}{!ownsTask ? ` · ${t('doctor.triageOtherCase')}` : ''}</p>
      <Button variant="outline" isDisabled={submitting} data-testid="doctor-cancel-agent" onPress={() => { invalidateConsent(); void run({ action: 'cancel', taskId, generation }); }}><Square size={14} aria-hidden="true" />{t('doctor.triageCancel')}</Button>
      <p className="doctor-muted">{t('doctor.triageCancelNotice')}</p>
    </div>}
    {status === 'cancelled' && <p role="status">{t('doctor.triageCancelled')}</p>}
    {ownsReport && report && <section className="doctor-section" data-testid="doctor-triage-report">
      <h3>{t('doctor.triageReport')}</h3><p>{report.summary}</p>
      {([
        ['triageReferences', report.evidenceRefs], ['triageHypotheses', report.hypotheses], ['triageExcludedHypotheses', report.excluded], ['triageGaps', report.gaps], ['triageNextSteps', report.nextSteps],
      ] as const).map(([label, values]) => <details className="doctor-disclosure" key={label}><summary>{t(`doctor.${label}`)}</summary><ul>{values.map((value, index) => <li key={index}>{value}</li>)}</ul></details>)}
      {report.evidenceRequest && <div className="doctor-stack-tight"><strong>{t('doctor.triageEvidenceRequest')}</strong><p>{report.evidenceRequest.reason}</p><p>{report.evidenceRequest.requestedScope}</p><p>{report.evidenceRequest.requestedCategories?.join(', ')}</p><p className="doctor-muted">{t('doctor.triageRequestNotConsent')}</p></div>}
      <p>{t('doctor.triageUsage', { calls: report.usage.requestsMade, bytes: report.usage.inputBytesSent, cost: report.usage.estimatedCost ?? t('doctor.triageUnknownCost') })}</p>
      <Button variant="primary" onPress={() => setView('export')}>{t('doctor.triageExportReport')}</Button>
    </section>}
    {diskUsage && <p className="doctor-muted">{t('doctor.triageDisk', { bytes: diskUsage.totalBytes })}</p>}
    {(!busy || preparedHere) && <div className="doctor-actions">
      {!busy && <Button variant="ghost" onPress={() => setView('export')}>{t('doctor.triageWithoutModel')}</Button>}
      {preparedHere && <Button variant="primary" isDisabled={!consent || submitting || !preview || !contents || !imagesReady || readStatus !== 'ready'} data-testid="doctor-start-agent" onPress={() => {
        if (taskId && preview && preparedHere && consent && contents && imagesReady) void run({ action: 'start', taskId, generation, previewId: preview.previewId, authorizationRevision: preview.authorizationRevision, consentConfirmed: true });
      }}>{submitting ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : <Bot size={15} aria-hidden="true" />}{t('doctor.triageStart')}</Button>}
    </div>}
  </div>;
}
