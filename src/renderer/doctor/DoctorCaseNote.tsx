import { useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@heroui/react';
import { useStore } from 'zustand';
import { useTranslation } from 'react-i18next';
import type { DoctorCase } from '../../shared/doctor';
import { DOCTOR_LIMITS, DoctorOperationError } from '../../shared/doctor';
import type { DesktopController } from '../useDesktop';
import { fieldInput } from '../ui';
export function DoctorCaseNote({ item, desktop }: { item: DoctorCase; desktop: DesktopController }) {
  const { t } = useTranslation();
  const revision = useStore(desktop.doctorStore, state => state.revision);
  const readStatus = useStore(desktop.doctorStore, state => state.readStatus);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const pending = useRef(false);
  const wasEditing = useRef(false);
  useLayoutEffect(() => {
    if (!editing && wasEditing.current) opener.current?.focus();
    wasEditing.current = editing;
  }, [editing]);
  useLayoutEffect(() => { if (editing && error && !busy) input.current?.focus(); }, [editing, error, busy]);
  if (!editing) return <Button ref={opener} className="doctor-edit-note" variant="ghost" size="sm" isDisabled={readStatus !== 'ready'} onPress={() => { setDraft(item.note); setEditing(true); setError(null); }}>{t('doctor.annotate')}</Button>;
  return <form className="doctor-stack" onSubmit={event => {
    event.preventDefault(); if (pending.current || readStatus !== 'ready') return;
    pending.current = true; setBusy(true); setError(null);
    void desktop.doctorAction({ action: 'annotate', expectedRevision: revision, caseId: item.id, note: draft.trim() })
      .then(() => setEditing(false))
      .catch(cause => setError(cause instanceof DoctorOperationError ? cause.code : 'unavailable'))
      .finally(() => { pending.current = false; setBusy(false); });
  }}>
    <label className="doctor-field">{t('doctor.noteLabel')}<textarea ref={input} className={`${fieldInput} doctor-note-edit`} autoFocus rows={3} value={draft} maxLength={DOCTOR_LIMITS.noteCharacters} disabled={busy} aria-invalid={Boolean(error)} onChange={event => setDraft(event.target.value)} /></label>
    {error && <p className="doctor-error" role="alert">{t(`doctor.errors.${error}`)}</p>}
    <div className="doctor-inline-actions doctor-inline-actions-end"><Button type="button" variant="ghost" isDisabled={busy} onPress={() => setEditing(false)}>{t('doctor.close')}</Button><Button type="submit" variant="primary" isDisabled={busy || readStatus !== 'ready'}>{t('doctor.captureAction')}</Button></div>
  </form>;
}
