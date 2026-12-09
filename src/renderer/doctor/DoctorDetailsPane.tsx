import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@heroui/react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { useStore } from "zustand";
import { AlertCircle, ArrowRight, ChevronLeft, ChevronRight, Info, RefreshCw } from "lucide-react";
import type { DesktopController } from "../useDesktop";
import type { DiagnosticsEvent, DiagnosticsName } from "../../shared/diagnostics";
import { DIAGNOSTICS_NAMES } from "../../shared/diagnostics";
import { SettingsSelect } from "../settings/components/SettingsPrimitives";
import { useDoctor } from "./context";
import { doctorEventsQueryOptions } from "./queries";
import { sessionDisplayTitle } from "../../shared/workspace";
import { useSessionDisplayLabels } from "../i18n";
import { DoctorCaseNote } from "./DoctorCaseNote";
import { DOCTOR_AGENT_UI_ENABLED } from "./features";


function DoctorEventRow({ event, time }: { event: DiagnosticsEvent; time: Intl.DateTimeFormat }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  return (
    <li className="doctor-event-row" data-testid="doctor-event-row" data-event-name={event.name}>
      <details className="doctor-event-fields" data-testid="doctor-event-fields"
        onToggle={event => setExpanded(event.currentTarget.open)}>
        <summary>
          <span className="doctor-event-heading">
            <span data-testid="doctor-event-name">{t(`doctor.eventNames.${event.name.replaceAll(".", "_")}`)}</span>
            <span className="doctor-event-meta">
              <span>{t("doctor.eventSequence", { seq: event.eventSeq })}</span>
              <time dateTime={new Date(event.observedAt).toISOString()}>{time.format(event.observedAt)}</time>
            </span>
          </span>
        </summary>
        {expanded && (
          <div className="doctor-event-raw">
            <span>{t("doctor.eventFields")}</span>
            <pre>{JSON.stringify(event, null, 2)}</pre>
          </div>
        )}
      </details>
    </li>
  );
}

export function DoctorDetailsPane({ desktop }: { desktop: DesktopController }) {
  const { t, i18n } = useTranslation();
  const sessionLabels = useSessionDisplayLabels();
  const { setView, activeCaseId } = useDoctor();
  const { doctorStore, doctorRead, workspace } = desktop;
  const cases = useStore(doctorStore, s => s.cases);
  const activeCase = useMemo(() => cases.find(item => item.id === activeCaseId) ?? null, [cases, activeCaseId]);
  const [selectedFilter, setSelectedFilter] = useState<DiagnosticsName | "all">("all");
  const [currentCursor, setCurrentCursor] = useState<string | undefined>();
  const [cursorHistory, setCursorHistory] = useState<Array<string | undefined>>([]);
  const activityHeading = useRef<HTMLHeadingElement>(null);
  // Paging replaces its focused controls while the next page is pending.
  useLayoutEffect(() => { activityHeading.current?.focus(); }, [currentCursor]);
  const time = useMemo(() => new Intl.DateTimeFormat(i18n.resolvedLanguage, { timeStyle: "medium" }), [i18n.resolvedLanguage]);
  const timestamp = useMemo(() => new Intl.DateTimeFormat(i18n.resolvedLanguage, {
    dateStyle: "medium", timeStyle: "short",
  }), [i18n.resolvedLanguage]);
  const query = useQuery(doctorEventsQueryOptions(doctorRead, activeCase?.id ?? "",
    activeCase?.evidenceId ?? "", activeCase?.revision ?? 0,
    selectedFilter === "all" ? undefined : selectedFilter, currentCursor));
  const resetPages = () => { setCurrentCursor(undefined); setCursorHistory([]); };
  const filterOptions = useMemo(() => [
    { id: "all", label: t("doctor.filterAll") },
    ...DIAGNOSTICS_NAMES.map(name => ({ id: name, label: t(`doctor.eventNames.${name.replaceAll(".", "_")}`) })),
  ], [t]);

  if (!activeCase) return (
    <div className="doctor-pane">
      <p className="doctor-error" role="alert">{t("doctor.errors.missing")}</p>
    </div>
  );

  const target = activeCase.target;
  const session = target.kind === "session" ? workspace.sessions.find(item => item.id === target.sessionId) : undefined;
  const scope = target.kind === "application" ? t("doctor.targetApplication")
    : t("doctor.targetSession", { title: session ? sessionDisplayTitle(session, "", sessionLabels) : target.sessionId.slice(0, 8) });
  const page = query.data?.type === "events" ? query.data.page : null;
  const unavailableIssue = query.data?.type === "unavailable" ? query.data.issue : null;
  const issues = page?.issues ?? activeCase.evidence.issues;

  return (
    <div className="doctor-pane">
      <div className="doctor-record-context doctor-section">
        <p className={`doctor-saved-note${activeCase.note ? "" : " doctor-muted"}`}>{activeCase.note || t("doctor.noNote")}</p>
        <div className="doctor-record-meta">
          <span title={scope}>{scope}</span>
          <time dateTime={new Date(activeCase.createdAt).toISOString()}>{timestamp.format(activeCase.createdAt)}</time>
        </div>

        <DoctorCaseNote key={activeCase.id} item={activeCase} desktop={desktop} />
      <div className="doctor-inline-actions">
        <Button variant="primary" onPress={() => setView("export")}>{t("doctor.bundleOpen")}<ArrowRight size={15} aria-hidden="true" /></Button>
        {DOCTOR_AGENT_UI_ENABLED && <Button variant="ghost" onPress={() => setView("triage")}>{t("doctor.triageOpen")}</Button>}
      </div>
      </div>

      <div className="doctor-detail-disclosures">
        <details className="doctor-disclosure" data-testid="doctor-gaps">
          <summary>{t("doctor.gapsTitle")}
            <span className={`doctor-evidence-state ml-2${activeCase.evidence.status === "partial" ? " doctor-evidence-state-partial" : ""}`}>
              {t(`doctor.status_${activeCase.evidence.status}`)}
            </span>
          </summary>
          <ul className="doctor-gap-list">
            {issues.map(issue => <li key={issue}>{t(`doctor.issues.${issue}`)}</li>)}
          </ul>
        </details>
        <details className="doctor-disclosure" data-testid="doctor-technical">
          <summary>{t("doctor.technicalTitle")}</summary>
          <dl className="doctor-technical-facts">
            {[
              [t("doctor.caseId"), activeCase.id],
              [t("doctor.evidenceId"), activeCase.evidenceId],
              [t("doctor.caseBootId"), activeCase.evidence.appBootId],
              [t("doctor.caseWatermark"), activeCase.evidence.watermark ?? t("doctor.notRecorded")],
              [t("doctor.caseSessionRef"), activeCase.evidence.sessionRef ?? t(target.kind === "application" ? "doctor.notApplicable" : "doctor.notRecorded")],
              [t("doctor.caseBuildRef"), activeCase.evidence.buildRef],
              [t("doctor.caseRuntimeRef"), activeCase.evidence.runtimeRef ?? t("doctor.noRuntime")],
            ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
          </dl>
        </details>
      </div>
      <details className="doctor-disclosure">
        <summary>{t("doctor.eventsTitle")}</summary>
      <section className="doctor-events-section" aria-label={t("doctor.eventsTitle")}>
        <div className="doctor-events-toolbar">
          <h3 ref={activityHeading} tabIndex={-1}>{t("doctor.eventsTitle")}</h3>
          <SettingsSelect label={t("doctor.filterLabel")} value={selectedFilter}
            options={filterOptions} testId="doctor-filter"
            onChange={value => { setSelectedFilter(DIAGNOSTICS_NAMES.find(name => name === value) ?? "all"); resetPages(); }} />
        </div>

        {page && (
          <div className="doctor-pagination">
            <span>{t("doctor.pageLabel", { page: cursorHistory.length + 1, count: page.events.length })}</span>
            <div>
              <Button type="button" variant="outline" size="sm" data-testid="doctor-prev"
                isDisabled={cursorHistory.length === 0 || query.isFetching}
                onPress={() => { setCurrentCursor(cursorHistory[cursorHistory.length - 1]); setCursorHistory(history => history.slice(0, -1)); }}>
                <ChevronLeft size={14} aria-hidden="true" />{t("doctor.pagePrev")}
              </Button>
              <Button type="button" variant="outline" size="sm" data-testid="doctor-next"
                isDisabled={!page.cursor || query.isFetching}
                onPress={() => { if (page.cursor) { setCursorHistory(history => [...history, currentCursor]); setCurrentCursor(page.cursor); } }}>
                {t("doctor.pageNext")}<ChevronRight size={14} aria-hidden="true" />
              </Button>
            </div>
          </div>
        )}
        {query.isError && (
          <div className="doctor-error" role="alert">
            <AlertCircle size={17} aria-hidden="true" />
            <p>{t("doctor.errors.unavailable")}</p>
            <Button type="button" variant="ghost" size="sm" className="ml-auto shrink-0 text-inherit" onPress={() => void query.refetch()}>
              <RefreshCw size={14} aria-hidden="true" />{t("doctor.retry")}
            </Button>
          </div>
        )}

        <div data-testid="doctor-events" className="doctor-events" aria-busy={query.isFetching}>
          {query.isLoading && !page && (
            <div className="doctor-initial-loading" role="status">
              <p>{t("doctor.loadingEvents")}</p>
              <div className="doctor-skeleton doctor-skeleton-wide" />
              <div className="doctor-skeleton doctor-skeleton-wide" />
            </div>
          )}
          {unavailableIssue && (
            <div className="doctor-empty-state" role="status">
              <Info size={21} aria-hidden="true" />
              <strong>{t("doctor.eventsUnavailableTitle")}</strong>
              <p>{t(`doctor.issues.${unavailableIssue}`)}</p>
              {currentCursor && <Button type="button" variant="ghost" size="sm" onPress={resetPages}>
                {t("doctor.firstPage")}<ArrowRight size={14} aria-hidden="true" />
              </Button>}
            </div>
          )}
          {page?.events.length === 0 && <p className="doctor-empty-state" role="status">{t("doctor.eventsEmpty")}</p>}
          {page && page.events.length > 0 && (
            <ol className="doctor-event-list">
              {page.events.map(event => <DoctorEventRow key={event.eventId} event={event} time={time} />)}
            </ol>
          )}
        </div>
      </section>
      </details>

    </div>
  );
}
