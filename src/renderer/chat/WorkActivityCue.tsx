import { useLayoutEffect, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import type { AgentStateView } from "../../shared/agent";
import { workActivityPhase } from "./work-activity-phase";

/** Only the compact cue floats over the transcript; the composer keeps its own space. */
export function WorkActivityCue({ scroller, owner, revision, status, busy, requestCount, atBottom, tailMounted = true, onJump }: {
  scroller: RefObject<HTMLDivElement | null>;
  owner: string;
  revision: number;
  status: AgentStateView["status"];
  busy: boolean;
  requestCount: number;
  atBottom: boolean;
  tailMounted?: boolean;
  onJump: () => void;
}) {
  const { t } = useTranslation();
  const [offscreen, setOffscreen] = useState(false);
  const phase = workActivityPhase(status, busy, requestCount);
  useLayoutEffect(() => {
    const viewport = scroller.current;
    if (!viewport) return;
    const measure = () => {
      const anchor = viewport.querySelector<HTMLElement>(".work-live-anchor");
      if (!anchor?.isConnected) { setOffscreen(false); return; }
      const turn = anchor.closest<HTMLElement>(".conversation-assistant-message") ?? viewport;
      // A tool row and the turn summary may both describe the same activity.
      // Do not duplicate a visible summary because an earlier row is offscreen.
      const focuses = [...turn.querySelectorAll<HTMLElement>(".work-current-action")]
        .filter(node => node.getClientRects().length > 0);
      const targets = focuses.length ? focuses : [anchor];
      const bounds = viewport.getBoundingClientRect();
      setOffscreen(targets.every(node => {
        const target = node.getBoundingClientRect();
        return target.bottom < bounds.top || target.top > bounds.bottom;
      }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    if (viewport.firstElementChild) observer.observe(viewport.firstElementChild);
    const contentObserver = new MutationObserver(measure);
    contentObserver.observe(viewport, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "open"] });
    viewport.addEventListener("scroll", measure, { passive: true });
    return () => { observer.disconnect(); contentObserver.disconnect(); viewport.removeEventListener("scroll", measure); };
  }, [scroller, owner, revision, phase, tailMounted]);
  // Pending decisions stay in RequestComposerSlot, outside all disclosures.
  const live = phase === "running" && (!tailMounted || offscreen);
  const visible = live || !atBottom;
  const label = live ? t("workStatus.working") : t("chat.jumpToLatest");
  const jumpLabel = t("chat.jumpToLatest");
  return <div className="work-activity-lane" data-live={live} data-testid="work-activity-lane">
    {visible && <button type="button" className="conversation-jump-latest work-activity-cue"
      onClick={onJump} title={jumpLabel} aria-label={live ? `${label}, ${jumpLabel}` : jumpLabel}>
      <span className={live ? "work-current-action" : undefined}>{label}</span>
    </button>}
  </div>;
}
