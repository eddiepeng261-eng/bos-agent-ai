import { useState } from "react";
import { useQuery, queryOptions } from "@tanstack/react-query";
import { Button } from "@heroui/react";
import { useTranslation } from "react-i18next";
import { desktopApi } from "../desktop-api";
import type { SharedDiagnosticsRead } from "../../shared/diagnostics-ui";
import { useDoctor } from "./context";
import { summarizeRecentFailure } from "./recent-failure-summary";

type FailureRead = Extract<SharedDiagnosticsRead, { action: 'failures' }>;
export function recentFailuresOptions(request: FailureRead) {
  return queryOptions({
    queryKey: ['diagnostics', 'failures', request] as const,
    queryFn: async ({ signal }) => {
      const read = desktopApi().readApplicationFailures;
      if (!read) throw new Error('Diagnostics unavailable');
      const result = await read(request);
      if (signal.aborted) throw new Error('Aborted');
      if (result.action !== 'failures') throw new Error('Invalid diagnostics response');
      return result;
    },
    networkMode: 'always', retry: false, staleTime: 0, gcTime: 60_000,
  });
}

export function RecentFailures() {
  const { t, i18n } = useTranslation();
  const { markHere, selectedTarget, submitting } = useDoctor();
  const [request, setRequest] = useState<FailureRead>(() => ({ action: 'failures', to: Date.now() }));
  const query = useQuery(recentFailuresOptions(request));
  const selected = selectedTarget.kind === 'application' ? selectedTarget.failure : undefined;
  const formatTime = (at: number) => new Date(at).toLocaleString(i18n.language);
  return <details className="doctor-disclosure" open={selected ? true : undefined} data-testid="doctor-recent-failures">
    <summary>{t('doctor.recentFailures')}</summary>
    <div className="doctor-disclosure-content">
      <div className="doctor-failures-toolbar">
        <p>{t('doctor.failureScope')}</p>
        <Button size="sm" variant="outline" isDisabled={query.isFetching} onPress={() => setRequest({ action: 'failures', to: Date.now() })}>
          {t(query.isError ? 'doctor.retry' : 'doctor.recentFailure.refresh')}
        </Button>
      </div>
      {selected && <p role="status">{t('doctor.failureSelected', { time: formatTime(selected.observedAt) })}</p>}
      {query.isPending && <p role="status">{t('doctor.failureLoading')}</p>}
      {query.isError && <p role="alert" className="doctor-error">{t('doctor.failureReadError')}</p>}
      {query.data?.issues.length ? <p className="doctor-notice">{t('doctor.failureGaps')}</p> : null}
      {query.isSuccess && !query.data.events.length && <p>{t('doctor.failureEmpty')}</p>}
      {!!query.data?.events.length && <ul className="doctor-failure-list">
        {query.data.events.map(event => {
          const { area, status, reason, explanation, details } = summarizeRecentFailure(event);
          const lead = t(`doctor.recentFailure.${explanation}`);
          const description = reason && status !== 'unconfirmed'
            ? t(`doctor.recentFailure.reason.${reason}`, { defaultValue: lead }) : lead;
          const labelId = `doctor-failure-${event.eventId}`;
          return <li key={event.eventId}>
            <div className="doctor-failure-heading">
              <div id={labelId} className="doctor-failure-label">
                <strong>{t(`doctor.recentFailure.status.${status}`, { area: t(`doctor.recentFailure.area.${area}`) })}</strong>
                <time dateTime={new Date(event.observedAt).toISOString()}>{formatTime(event.observedAt)}</time>
              </div>
              <p>{description}</p>
            </div>
            <div className="doctor-failure-actions">
              <Button size="sm" variant="outline" aria-describedby={labelId} isDisabled={submitting}
                onPress={() => void markHere({ kind: 'application', failure: {
                  appBootId: event.appBootId, eventSeq: event.eventSeq, observedAt: event.observedAt, recorded: true,
                  ...(event.scope.hostOperationId ? { operationId: event.scope.hostOperationId } : {}),
                } })}>{t('doctor.recentFailure.attach')}</Button>
            </div>
            <details className="doctor-event-fields doctor-failure-details">
              <summary aria-describedby={labelId}>{t('doctor.technicalTitle')}</summary>
              <pre>{JSON.stringify(details, null, 2)}</pre>
            </details>
          </li>;
        })}
      </ul>}
      {query.data?.before && <Button size="sm" variant="outline" isDisabled={query.isFetching} onPress={() => setRequest({ ...request, before: query.data?.before })}>{t('doctor.archiveNext')}</Button>}
    </div>
  </details>;
}
