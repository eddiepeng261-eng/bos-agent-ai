import { useTranslation } from "react-i18next";
import type { McpProbeResult } from "../../shared/mcp";
import { CubeIcon } from "../ui/CubeIcon";

export function McpProbeFeedback({ probe }: { probe: McpProbeResult }) {
  const { t } = useTranslation();
  return (
    <div className="mcp-probe-result" data-success={probe.ok}>
      <div className="mcp-probe-summary" role="status">
        <CubeIcon name={probe.ok ? "check" : "xmark"} size={16} />
        <div className="min-w-0">
          <strong>{t(probe.ok ? "mcp.probeOk" : "mcp.probeFailed")}</strong>
          {probe.ok ? (
            <>
              {probe.serverName && (
                <p className="mcp-probe-server">
                  <bdi>{probe.serverName}</bdi>
                  {probe.serverVersion && (
                    <>
                      {" "}
                      · <bdi>{probe.serverVersion}</bdi>
                    </>
                  )}
                </p>
              )}
              <p>{t("mcp.probeToolCount", { count: probe.toolCount })}</p>
            </>
          ) : (
            <p>{t(`mcp.probeErrors.${probe.reason}`)}</p>
          )}
        </div>
      </div>
      {probe.ok && probe.tools.length > 0 && (
        <details className="mcp-probe-tools">
          <summary>{t("mcp.probeViewTools")}</summary>
          <ul tabIndex={0} aria-label={t("mcp.probeToolList")}>
            {probe.tools.map((tool, index) => (
              <li key={index}>
                <code>
                  <bdi>{tool}</bdi>
                </code>
              </li>
            ))}
          </ul>
          {probe.toolCount > probe.tools.length && (
            <p>{t("mcp.probeToolLimit", { count: probe.tools.length })}</p>
          )}
        </details>
      )}
    </div>
  );
}
