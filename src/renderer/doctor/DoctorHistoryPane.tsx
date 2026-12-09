import { useQuery } from "@tanstack/react-query";
import { doctorArchiveQueryOptions } from "./queries";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@heroui/react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { AlertCircle, ChevronRight, FileText, Loader2, Plus, RefreshCw } from "lucide-react";
import type { DesktopController } from "../useDesktop";
import { DoctorOperationError, type DoctorCase, type DoctorErrorCode } from "../../shared/doctor";
import { useDoctor } from "./context";
import { sessionDisplayTitle } from "../../shared/workspace";
import { useSessionDisplayLabels } from "../i18n";

export function DoctorHistoryPane({ desktop }: { desktop: DesktopController }) {
  const { t, i18n } = useTranslation();
  const sessionLabels = useSessionDisplayLabels();
  const { isOpen, setView, setActiveCaseId, setCaptureError, noteDraft, selectedTarget, submitting } = useDoctor();
  const { doctorStore, doctorAction, refreshDoctorSnapshot, workspace } = desktop;
  const cases = useStore(doctorStore, s => s.cases);
  const revision = useStore(doctorStore, s => s.revision);
  const currentCaseId = useStore(doctorStore, s => s.currentCaseId);
  const readStatus = useStore(doctorStore, s => s.readStatus);
  const readIssue = useStore(doctorStore, s => s.readIssue);
  const readFailed = readStatus === "error" || readStatus === "unavailable";
  const readPending = readStatus === "idle" || readStatus === "loading";
  const [archiveCursors, setArchiveCursors] = useState<readonly (string | undefined)[]>([undefined]);
  const archive = useQuery({ ...doctorArchiveQueryOptions(desktop.doctorRead, revision, archiveCursors.at(-1)), enabled: isOpen && readStatus === "ready" });
  const [selectingCaseId, setSelectingCaseId] = useState<string | null>(null);
  const [error, setError] = useState<DoctorErrorCode | null>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const readErrorRef = useRef<HTMLDivElement>(null);
  const mounted = useRef(true);
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useLayoutEffect(() => {
    if (!isOpen || selectingCaseId) return;
    if (error) errorRef.current?.focus();
    else if (readFailed && document.activeElement === document.body) readErrorRef.current?.focus();
  }, [isOpen, error, readFailed, selectingCaseId]);
  const sessionNames = useMemo(() => new Map(workspace.sessions.map(session => [
    session.id, sessionDisplayTitle(session, "", sessionLabels),
  ])), [workspace.sessions, sessionLabels]);
  const timestamp = useMemo(() => new Intl.DateTimeFormat(i18n.resolvedLanguage, {
    dateStyle: "medium", timeStyle: "short",
  }), [i18n.resolvedLanguage]);
  const select = async (item: DoctorCase) => {
    if (selectingCaseId || readStatus !== "ready") return;
    setSelectingCaseId(item.id); setError(null);
    try {
      const snapshot = await doctorAction({ action: "select", expectedRevision: revision, caseId: item.id });
      if (mounted.current) { setActiveCaseId(snapshot.currentCaseId); setView("details"); }
    } catch (error) {
      setError(error instanceof DoctorOperationError ? error.code : "unavailable");
    } finally { setSelectingCaseId(null); }
  };

  const records = (rows: readonly DoctorCase[]) => (
        <ol className="doctor-history-list">
          {rows.map(item => {
            const scope = item.target.kind === "application" ? t("doctor.targetApplication")
              : t("doctor.targetSession", { title: sessionNames.get(item.target.sessionId) ?? item.target.sessionId.slice(0, 8) });
            return (
              <li key={item.id}>
                <Button type="button" variant="ghost" data-testid={`doctor-case-${item.id}`} className="doctor-history-record"
                  isDisabled={submitting || selectingCaseId !== null || readStatus !== "ready"}
                  aria-current={readStatus === "ready" && item.id === currentCaseId ? "true" : undefined}
                  onPress={() => void select(item)}>
                  <FileText size={20} aria-hidden="true" />
                  <span className="doctor-history-copy">
                    <span className={`doctor-history-note${item.note ? "" : " doctor-muted"}`}>{item.note || t("doctor.noNote")}</span>
                    <span className="doctor-record-meta">
                      <span title={scope}>{scope}</span>
                      <time dateTime={new Date(item.createdAt).toISOString()}>{timestamp.format(item.createdAt)}</time>
                    </span>
                  </span>
                  {selectingCaseId === item.id ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <ChevronRight size={16} aria-hidden="true" />}
                </Button>
              </li>
            );
          })}
        </ol>
  );

  return (
    <div className="doctor-pane">
      <div className="doctor-pane-toolbar">
        <Button type="button" variant="outline" size="sm" data-testid="doctor-history-new"
          isDisabled={selectingCaseId !== null}
          onPress={() => { setCaptureError(null); setView("capture"); }}>
          <Plus size={15} aria-hidden="true" />
          {t(noteDraft || selectedTarget.kind === "session" ? "doctor.draftResume" : "doctor.newIssue")}
        </Button>
      </div>
      {readFailed && (
        <div ref={readErrorRef} tabIndex={-1} className="doctor-error" role="alert">
          <AlertCircle size={17} aria-hidden="true" />
          <div className="doctor-stack-tight">
            <strong>{t("doctor.statusUnavailable")}</strong>
            <p>{readIssue ? t(`doctor.issues.${readIssue}`) : t("doctor.errors.unavailable")}</p>
          </div>
          <Button type="button" variant="ghost" size="sm" className="ml-auto shrink-0 text-inherit"
            data-testid="doctor-history-retry" onPress={() => void refreshDoctorSnapshot()}>
            <RefreshCw size={14} aria-hidden="true" />{t("doctor.retry")}
          </Button>
        </div>
      )}
      {readPending && (
        <div className="doctor-initial-loading" role="status" aria-busy="true">
          <p>{t("doctor.loadingRecords")}</p>
          {cases.length === 0 && <div className="doctor-skeleton doctor-skeleton-wide" />}
        </div>
      )}
      {error && <p ref={errorRef} tabIndex={-1} className="doctor-error" role="alert">{t(`doctor.errors.${error}`)}</p>}
      {cases.length === 0 && readStatus === "ready" && <p className="doctor-empty-state">{t("doctor.historyEmpty")}</p>}
      {cases.length > 0 && records(cases)}
      <section className="doctor-section" aria-label={t("doctor.archivedHistory")}>
        <h3>{t("doctor.archivedHistory")}</h3>
        {archive.isPending && <p role="status">{t("doctor.loadingRecords")}</p>}
        {archive.isError && <div className="doctor-error" role="alert"><p>{t("doctor.archiveUnavailable")}</p><Button variant="ghost" size="sm" onPress={() => void archive.refetch()}>{t("doctor.retry")}</Button></div>}
        {archive.data && records(archive.data.cases)}
        {archive.data?.cases.length === 0 && <p className="doctor-muted">{t("doctor.archiveEmpty")}</p>}
        <div className="doctor-inline-actions">
          <Button variant="ghost" size="sm" isDisabled={archiveCursors.length === 1 || archive.isFetching} onPress={() => setArchiveCursors(values => values.slice(0, -1))}>{t("doctor.archivePrevious")}</Button>
          <Button variant="ghost" size="sm" isDisabled={!archive.data?.nextCursor || archive.isFetching} onPress={() => { const cursor = archive.data?.nextCursor; if (cursor) setArchiveCursors(values => [...values, cursor]); }}>{t("doctor.archiveNext")}</Button>
        </div>
      </section>
    </div>
  );
}
