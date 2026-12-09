import { useMemo, useRef, useState } from 'react';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bug, ChevronDown, CircleAlert, LoaderCircle, RefreshCw, Search, Trash2, X } from 'lucide-react';
import type { DiagnosticsBoot } from '../../shared/diagnostics-ui';
import { desktopApi } from '../desktop-api';
import { diagnosticsBootsQuery, diagnosticsEventsQuery, diagnosticsQueryKeys, diagnosticsSessionsQuery } from './queries';
import './DebugTracePanel.css';

export function DebugTracePanel() {
  const english = document.documentElement.lang.startsWith('en');
  const text = english ? {
    subtitle: 'Safety metadata · fixed watermark · 100 events / 256 KiB per page',
    boots: 'Application boots', sessions: 'Opaque session scopes', all: 'All events in boot',
    refresh: 'Refresh snapshot', close: 'Close', clear: 'Clear session metadata',
    confirm: 'Permanently clear retained metadata for this opaque session across all application boots? This does not delete business history or saved exports.',
    loading: 'Loading…', empty: 'No retained records', failed: 'Read failed (retained data may be stale)',
    retry: 'Retry', more: 'Load next page', search: 'Filter loaded safe metadata', scopes: 'Filter opaque session IDs',
    details: 'Safe event metadata', select: 'Select an event',
    note: 'Content capture and authorization are managed in Doctor. Debugger reads safety metadata only; opening or closing it does not enable or disable collection.',
    coverage: 'Coverage issues', unknown: 'Not read / unknown', noMatch: 'No matching records in loaded pages',
  } : {
    subtitle: '安全元数据 · 固定水位 · 每页 100 条 / 256 KiB',
    boots: '应用启动实例', sessions: '不透明会话范围', all: '此启动实例全部事件',
    refresh: '刷新快照', close: '关闭', clear: '清理会话元数据',
    confirm: '永久清理此不透明会话在所有应用启动实例中保留的元数据？不会删除业务历史或已保存的导出文件。',
    loading: '正在读取…', empty: '没有保留的记录', failed: '读取失败（已有数据可能已过期）',
    retry: '重试', more: '读取下一页', search: '筛选已加载的安全元数据', scopes: '筛选不透明会话标识',
    details: '安全事件元数据', select: '选择一条事件',
    note: '内容采集和授权请在 Doctor 中管理。Debugger 只读取安全元数据；打开或关闭窗口不会启用或停用常态采集。',
    coverage: '覆盖限制', unknown: '尚未读取 / 未知', noMatch: '已加载页中没有匹配记录',
  };
  const queryClient = useQueryClient();
  const bootsQuery = useQuery(diagnosticsBootsQuery());
  const [chosenBoot, setChosenBoot] = useState<DiagnosticsBoot | null>(null);
  // The chosen object fixes the boundary until the user explicitly refreshes/selects another boot.
  const boot = chosenBoot ?? bootsQuery.data?.boots[0] ?? null;
  const [sessionId, setSessionId] = useState<string | undefined>();
  const [scopeSearch, setScopeSearch] = useState('');
  const [eventSearch, setEventSearch] = useState('');
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [commandError, setCommandError] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  const clearInFlight = useRef(false);
  const scopesQuery = useInfiniteQuery(diagnosticsSessionsQuery(boot?.appBootId ?? null, boot?.watermark ?? 0));
  const resource = useMemo(() => boot ? { appBootId: boot.appBootId, watermark: boot.watermark, sessionId } : null,
    [boot, sessionId]);
  const eventsQuery = useInfiniteQuery(diagnosticsEventsQuery(resource));
  const scopes = scopesQuery.data?.pages.flatMap((page) => page.sessionIds) ?? [];
  const events = useMemo(() => eventsQuery.data?.pages.flatMap((page) => page.events) ?? [], [eventsQuery.data]);
  const visibleEvents = useMemo(() => {
    const search = eventSearch.trim().toLowerCase();
    return search ? events.filter((event) => JSON.stringify(event).toLowerCase().includes(search)) : events;
  }, [events, eventSearch]);
  const selectedEvent = events.find((event) => event.eventId === selectedEventId);
  const issues = [...new Set(eventsQuery.data?.pages.flatMap((page) => page.issues) ?? boot?.issues ?? [])];
  const locale = english ? 'en-US' : 'zh-CN';
  const selectBoot = (next: DiagnosticsBoot | null) => {
    setChosenBoot(next);
    setSessionId(undefined);
    setSelectedEventId(null);
    setCommandError(null);
  };
  const clearSession = async () => {
    if (!sessionId || clearInFlight.current || !window.confirm(`${text.confirm}\n\n${sessionId}`)) return;
    const targetSessionId = sessionId;
    clearInFlight.current = true;
    setClearing(true);
    setCommandError(null);
    try {
      const clear = desktopApi().diagnosticsClearSession;
      if (!clear) throw new Error('Debugger is available only in debug builds');
      await clear({ action: 'clearSession', sessionId: targetSessionId, confirmed: true });
      setSelectedEventId(null);
      // Clear revokes fixed-watermark pages, including pages for other boots sharing this scope.
      await queryClient.resetQueries({ queryKey: diagnosticsQueryKeys.all });
    } catch (error) {
      setCommandError(error instanceof Error ? error.message : String(error));
    } finally {
      clearInFlight.current = false;
      setClearing(false);
    }
  };

  return <section className="debug-trace-panel" aria-label="Bosagent Debugger">
    <header className="debug-trace-header">
      <div className="min-w-0"><div className="flex items-center gap-2 text-[14px] font-semibold text-ui-heading"><Bug size={16} /> Bosagent Debugger</div>
        <p className="m-0 mt-1 text-[11px] text-muted">{text.subtitle}</p></div>
      <div className="flex shrink-0 items-center gap-1.5">
        <button className="debug-trace-icon-button" title={text.refresh} aria-label={text.refresh} disabled={clearing || bootsQuery.isFetching} onClick={() => {
          void bootsQuery.refetch().then((result) => { if (result.data && !result.isError) selectBoot(result.data.boots.find((entry) => entry.appBootId === boot?.appBootId) ?? result.data.boots[0] ?? null); });
        }}><RefreshCw size={15} /></button>
        <button className="debug-trace-icon-button" aria-label={text.close} title={text.close} onClick={() => window.close()}><X size={16} /></button>
      </div>
    </header>
    <div className="debug-trace-body">
      <aside className="debug-trace-sessions">
        <div className="debug-trace-section-heading">{text.boots}</div>
        <label className="debug-trace-search"><select aria-label={text.boots} className="w-full bg-transparent" value={boot?.appBootId ?? ''} onChange={(event) => selectBoot(bootsQuery.data?.boots.find((entry) => entry.appBootId === event.target.value) ?? null)} disabled={clearing}>
          {!boot ? <option value="">{text.unknown}</option> : null}
          {bootsQuery.data?.boots.map((entry) => <option value={entry.appBootId} key={entry.appBootId}>{entry.appBootId}</option>)}
        </select></label>
        {bootsQuery.isPending ? <div className="debug-trace-empty"><LoaderCircle size={16} className="animate-spin" />{text.loading}</div> : null}
        {bootsQuery.isError ? <div role="alert" className="debug-trace-error">{text.failed}: {bootsQuery.error.message}<button onClick={() => void bootsQuery.refetch()}>{text.retry}</button></div> : null}
        {bootsQuery.isSuccess && !bootsQuery.data.boots.length ? <div className="debug-trace-empty">{text.empty}</div> : null}
        <div className="debug-trace-section-heading">{text.sessions}</div>
        <label className="debug-trace-search"><Search size={14} /><input aria-label={text.scopes} placeholder={text.scopes} value={scopeSearch} onChange={(event) => setScopeSearch(event.target.value)} /></label>
        <div className="debug-trace-session-list">
          {boot ? <button className={`debug-trace-session ${sessionId === undefined ? 'is-selected' : ''}`} disabled={clearing} onClick={() => { setSessionId(undefined); setSelectedEventId(null); }}>{text.all}</button> : null}
          {scopes.filter((id) => id.toLowerCase().includes(scopeSearch.toLowerCase())).map((id) => <button key={id} className={`debug-trace-session ${sessionId === id ? 'is-selected' : ''}`} disabled={clearing} onClick={() => { setSessionId(id); setSelectedEventId(null); }} aria-current={sessionId === id ? 'true' : undefined}><span className="debug-trace-session-title">{id}</span></button>)}
          {scopesQuery.isFetching ? <div className="debug-trace-empty">{text.loading}</div> : null}
          {scopesQuery.isError ? <div role="alert" className="debug-trace-error">{text.failed}: {scopesQuery.error.message}<button onClick={() => void scopesQuery.refetch()}>{text.retry}</button></div> : null}
          {scopesQuery.hasNextPage ? <button className="debug-trace-load-older" disabled={scopesQuery.isFetching} onClick={() => void scopesQuery.fetchNextPage()}>{text.more}</button> : null}
        </div>
        <div className="debug-trace-session-footer">{boot ? `${new Date(boot.openedAt).toLocaleString(locale)} · #${boot.watermark}` : text.unknown}</div>
      </aside>
      <main className="debug-trace-timeline">
        <div className="debug-trace-timeline-heading"><div className="min-w-0 truncate text-[13px] font-semibold">{sessionId ?? text.all}</div>
          <button className="debug-trace-icon-button" aria-label={text.clear} title={text.clear} disabled={!sessionId || clearing || scopesQuery.isError} onClick={() => void clearSession()}><Trash2 size={14} /></button></div>
        <div className="debug-trace-capture-note">{text.note}</div>
        {commandError ? <div role="alert" className="debug-trace-error">{commandError}</div> : null}
        <div className="debug-trace-filter-row"><label className="debug-trace-search debug-trace-event-search"><Search size={14} /><input aria-label={text.search} placeholder={text.search} value={eventSearch} onChange={(event) => setEventSearch(event.target.value)} /></label><span className="text-[10px] text-muted">{visibleEvents.length} / {events.length}</span></div>
        <div className="debug-trace-event-list" aria-live="polite">
          {boot && eventsQuery.isPending ? <div className="debug-trace-empty"><LoaderCircle size={16} className="animate-spin" />{text.loading}</div> : null}
          {eventsQuery.isError ? <div role="alert" className="debug-trace-error"><CircleAlert size={15} />{text.failed}: {eventsQuery.error.message}<button onClick={() => void eventsQuery.refetch()}>{text.retry}</button></div> : null}
          {eventsQuery.isSuccess && !visibleEvents.length ? <div className="debug-trace-empty">{events.length ? text.noMatch : text.empty}</div> : null}
          {visibleEvents.map((event) => <button key={event.eventId} className={`debug-trace-event ${selectedEventId === event.eventId ? 'is-selected' : ''}`} onClick={() => setSelectedEventId(event.eventId)}>
            <span className="debug-trace-level-marker level-info" /><span className="debug-trace-event-time">{new Date(event.observedAt).toLocaleTimeString(locale)}</span>
            <span className="debug-trace-event-main"><span className="debug-trace-event-name">{event.name}</span><span className="debug-trace-event-meta">#{event.eventSeq}</span></span>
          </button>)}
          {eventsQuery.hasNextPage ? <button className="debug-trace-load-older" disabled={eventsQuery.isFetchingNextPage} onClick={() => void eventsQuery.fetchNextPage()}>{eventsQuery.isFetchingNextPage ? <LoaderCircle size={13} className="animate-spin" /> : <ChevronDown size={13} />}{text.more}</button> : null}
        </div>
      </main>
      <aside className="debug-trace-inspector"><div className="debug-trace-section-heading">{text.details}</div>
        <div className="debug-trace-inspector-content"><div className="debug-trace-detail-heading">{text.coverage}</div><div className="debug-trace-capture-note">{eventsQuery.isSuccess ? (issues.join(', ') || (english ? 'No recorded issues in this page scope; this does not prove complete source coverage.' : '此页范围没有已记录的限制；这不证明所有来源覆盖完整。')) : text.unknown}</div>
          {selectedEvent ? <dl className="debug-trace-metadata"><div><dt>#{selectedEvent.eventSeq} · {selectedEvent.name}</dt><dd><pre>{JSON.stringify(selectedEvent, null, 2)}</pre></dd></div></dl> : <div className="debug-trace-empty">{text.select}</div>}
        </div>
      </aside>
    </div>
  </section>;
}
