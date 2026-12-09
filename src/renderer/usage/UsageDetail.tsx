import { formatTokens } from "./token-format";
import { useTranslation } from "react-i18next";
import { useLayoutEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CubeIcon } from "../ui/CubeIcon";
import "./UsageDetail.css";
import type { UsageScope } from "../../shared/usage";
import { usageQuery } from "./queries";
import {
  Metric,
  Paging,
  modelIdentity,
  format,
  dateTime,
  timeZone,
} from "./usage-primitives";

const amount = (value: number | null) => format(value ?? 0);

export function UsageDetail({
  target,
  close,
  snapshotId,
}: {
  target: { id: string; scope: UsageScope };
  close: () => void;
  snapshotId?: string;
}) {
  const { t, i18n } = useTranslation(undefined, { keyPrefix: "usage" });
  const [page, setPage] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node) return;
    const opener = document.activeElement;
    node.showModal();
    return () => {
      node.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);
  const query = useQuery(
    usageQuery({
      type: "session",
      snapshotId,
      timeZone,
      sessionId: target.id,
      scope: target.scope,
      offset: page * 50,
    }),
  );
  const data = query.data?.type === "session" ? query.data.data : undefined;
  return (
    <dialog
      ref={dialog}
      className="usage-drawer usage-session-dialog"
      aria-labelledby="usage-detail-title"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          const rect = event.currentTarget.getBoundingClientRect();
          if (
            event.clientX < rect.left ||
            event.clientX > rect.right ||
            event.clientY < rect.top ||
            event.clientY > rect.bottom
          )
            close();
        }
      }}
    >
      <header className="usage-drawer-header">
        <h2 id="usage-detail-title">{t("sessionUsage")}</h2>
        {data && (
          <>
            <h3 title={data.title}>{data.title}</h3>
          </>
        )}
      </header>
      <button
        type="button"
        className="usage-drawer-close"
        aria-label={t("close")}
        onClick={close}
      >
        <CubeIcon name="xmark" size={32} />
      </button>
      <div className="usage-drawer-body">
        {query.isPending && <p role="status">{t("loading")}</p>}
        {query.isError && (
          <button
            type="button"
            className="usage-link"
            onClick={() => void query.refetch()}
          >
            {t("detailFailed")}
          </button>
        )}
        {data && (
          <div className="usage-drawer-sections">
            <div className="usage-drawer-metrics">
              <Metric
                label={t("periodTokens")}
                value={formatTokens(
                  data.totals.tokens,
                  i18n.resolvedLanguage ?? i18n.language,
                )}
                note={t("recordedTokens", {
                  tokens: format(data.totals.tokens),
                })}
              />
              <Metric
                label={t("recordedCalls")}
                value={data.totals.calls}
                note={t("callsOnce")}
              />
            </div>
            <section className="usage-drawer-agents">
              <h3>{t("agentUsage")}</h3>
              {data.agents.map((agent) => (
                <div key={agent.agent} className="usage-list-row">
                  <span className="usage-agent-name">
                    {agent.agent === "main" ? t("mainAgent") : agent.agent}
                  </span>
                  <strong
                    title={t("tokenValue", { tokens: format(agent.tokens) })}
                  >
                    {t("tokenValue", {
                      tokens: formatTokens(
                        agent.tokens,
                        i18n.resolvedLanguage ?? i18n.language,
                      ),
                    })}
                  </strong>
                  <small>
                    {t("callCount", { calls: format(agent.calls) })}
                  </small>
                </div>
              ))}
              {!data.agents.length && <p>{t("agentEmpty")}</p>}
            </section>
            <section className="usage-drawer-calls">
              <h3>{t("callHistory")}</h3>
              {data.calls.map((call) => (
                <article key={call.id} className="usage-drawer-call">
                  <h4>
                    {dateTime(call.time)} · {modelIdentity(call.model).name}
                  </h4>
                  <p>{t("callTokens", { tokens: amount(call.total) })}</p>
                  <p className="usage-call-counts">
                    {t("callParts", {
                      input: amount(call.input),
                      cacheRead: amount(call.cacheRead),
                      cacheWrite: amount(call.cacheWrite),
                      output: amount(call.output),
                    })}
                  </p>
                </article>
              ))}
              {!data.calls.length && <p>{t("emptyCalls")}</p>}
              <Paging page={page} more={data.more} onPage={setPage} />
            </section>
          </div>
        )}
      </div>
    </dialog>
  );
}
