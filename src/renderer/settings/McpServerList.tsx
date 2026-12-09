import { useTranslation } from "react-i18next";
import { LoaderCircle, LogIn, LogOut } from "lucide-react";
import type { McpServerView } from "../../shared/mcp";
import { CubeIcon } from "../ui/CubeIcon";
import { btn, btnDanger } from "../ui";
import { endpointLabel } from "./mcp-form";

export type McpOAuthBusy = {
  name: string;
  action: "login" | "logout" | "cancel";
};
export type McpOAuthAction =
  | "mcpOAuthLogin"
  | "mcpOAuthLogout"
  | "mcpOAuthCancel";
export type McpOAuthMessage =
  | "mcp.loggedIn"
  | "mcp.cancelledAuth"
  | "mcp.loggedOut";
const SPIN = "animate-[spin_0.8s_linear_infinite]";
const OAUTH_BADGES: Record<
  NonNullable<McpServerView["oauth"]>["status"],
  { labelKey: string; className: string }
> = {
  logged_out: {
    labelKey: "mcp.oauthBadges.logged_out",
    className:
      "inline-flex items-center rounded-full bg-default px-2 py-0.5 text-[11px] font-semibold leading-tight text-muted",
  },
  authorizing: {
    labelKey: "mcp.oauthBadges.authorizing",
    className:
      "inline-flex items-center rounded-full bg-accent/10 px-2 py-0.5 text-[11px] font-semibold leading-tight text-link",
  },
  logged_in: {
    labelKey: "mcp.oauthBadges.logged_in",
    className:
      "inline-flex items-center rounded-full bg-success-soft px-2 py-0.5 text-[11px] font-semibold leading-tight text-success-soft-foreground",
  },
  needs_reauth: {
    labelKey: "mcp.oauthBadges.needs_reauth",
    className:
      "inline-flex items-center rounded-full bg-warning-soft px-2 py-0.5 text-[11px] font-semibold leading-tight text-warning-soft-foreground",
  },
  error: {
    labelKey: "mcp.oauthBadges.error",
    className:
      "inline-flex items-center rounded-full bg-danger-soft px-2 py-0.5 text-[11px] font-semibold leading-tight text-danger-soft-foreground",
  },
};

export function McpServerList({
  servers,
  totalCount,
  editing,
  busy,
  testing,
  oauthBusy,
  onEdit,
  onDelete,
  onToggle,
  onTest,
  onOAuth,
}: {
  servers: readonly McpServerView[];
  totalCount: number;
  editing: string | null;
  busy: boolean;
  testing: string | null;
  oauthBusy: McpOAuthBusy | null;
  onEdit: (server: McpServerView) => void;
  onDelete: (name: string) => void;
  onToggle: (server: McpServerView) => void;
  onTest: (name: string) => void;
  onOAuth: (
    action: McpOAuthAction,
    name: string,
    message: McpOAuthMessage,
  ) => void;
}) {
  const { t } = useTranslation();
  return (
    <section>
      <h2 className="mcp-list-title">
        {t("mcp.configuredServers")} · {totalCount}
      </h2>
      {servers.length === 0 && <p role="status">{t("mcp.noMatches")}</p>}
      <ul className="mcp-server-list" aria-label={t("mcp.serversAria")}>
        {servers.map((server) => {
          const rowTesting = testing === server.name;
          // The snapshot only flips to "authorizing" when a command
          // resolves; while our own login request is in flight the local
          // state must drive the badge, hint and cancel button.
          const authorizing =
            server.oauth?.status === "authorizing" ||
            (oauthBusy?.name === server.name && oauthBusy.action === "login");
          const rowBusy = oauthBusy?.name === server.name;
          return (
            <li
              className={
                editing === server.name
                  ? "settings-mcp-server is-editing"
                  : "settings-mcp-server"
              }
              key={server.name}
            >
              <div
                className="grid h-9 w-9 place-items-center rounded-[10px] bg-default text-foreground"
                aria-hidden
              >
                <CubeIcon
                  name={server.transport === "stdio" ? "terminal" : "earth"}
                  size={20}
                />
              </div>
              <div className="grid min-w-0 gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <strong className="text-sm font-semibold text-foreground">
                    {server.name}
                  </strong>
                  <span
                    className={
                      server.enabled
                        ? "inline-flex items-center rounded-full bg-accent/10 px-2 py-0.5 text-[11px] font-semibold leading-tight text-link"
                        : "inline-flex items-center rounded-full bg-default px-2 py-0.5 text-[11px] font-semibold leading-tight text-muted"
                    }
                  >
                    {server.enabled ? t("mcp.enabled") : t("mcp.disabled")}
                  </span>
                  {(server.secretEnvKeys.length > 0 ||
                    server.secretHeaderKeys.length > 0) && (
                    <span className="inline-flex items-center rounded-full bg-warning-soft px-2 py-0.5 text-[11px] font-semibold leading-tight text-warning-soft-foreground">
                      {t("mcp.hasSecrets")}
                    </span>
                  )}
                  {server.auth === "oauth" && server.oauth && (
                    <span
                      className={
                        authorizing
                          ? OAUTH_BADGES.authorizing.className
                          : OAUTH_BADGES[server.oauth.status].className
                      }
                    >
                      {authorizing
                        ? t(OAUTH_BADGES.authorizing.labelKey)
                        : t(OAUTH_BADGES[server.oauth.status].labelKey)}
                    </span>
                  )}
                </div>
                <span className="text-xs leading-relaxed wrap-anywhere text-muted">
                  {server.transport === "stdio" ? "stdio" : "HTTP"} ·{" "}
                  <code className="font-mono text-[11.5px] text-foreground">
                    {endpointLabel(server)(
                      t("mcp.endpointNoCommand"),
                      t("mcp.endpointNoUrl"),
                    )}
                  </code>
                </span>
                {server.auth === "oauth" &&
                  (authorizing || server.oauth?.detail) && (
                    <span
                      className="text-xs leading-relaxed wrap-anywhere text-muted"
                      role="status"
                    >
                      {authorizing
                        ? t("mcp.browserOpened")
                        : server.oauth?.detail}
                    </span>
                  )}
              </div>
              <div className="settings-mcp-actions">
                {server.auth === "oauth" &&
                  server.oauth &&
                  !authorizing &&
                  server.oauth.status !== "logged_in" && (
                    <button
                      type="button"
                      className={`${btn} px-2.5 py-1.5 enabled:cursor-pointer disabled:cursor-not-allowed!`}
                      disabled={busy || rowBusy}
                      title={t("mcp.browserLoginTitle")}
                      onClick={() =>
                        onOAuth("mcpOAuthLogin", server.name, "mcp.loggedIn")
                      }
                    >
                      {rowBusy ? (
                        <LoaderCircle size={14} className={SPIN} />
                      ) : (
                        <LogIn size={14} />
                      )}
                      {server.oauth.status === "logged_out"
                        ? t("mcp.login")
                        : t("mcp.reauthorize")}
                    </button>
                  )}
                {server.auth === "oauth" && server.oauth && authorizing && (
                  <button
                    type="button"
                    className={`${btn} px-2.5 py-1.5 enabled:cursor-pointer disabled:cursor-not-allowed!`}
                    disabled={busy || (rowBusy && oauthBusy.action !== "login")}
                    onClick={() =>
                      onOAuth(
                        "mcpOAuthCancel",
                        server.name,
                        "mcp.cancelledAuth",
                      )
                    }
                  >
                    {t("mcp.cancelAuth")}
                  </button>
                )}
                {server.auth === "oauth" &&
                  server.oauth &&
                  (authorizing ||
                    server.oauth.status === "logged_in" ||
                    server.oauth.status === "error") && (
                    <button
                      type="button"
                      className={`${btn} px-2.5 py-1.5 enabled:cursor-pointer disabled:cursor-not-allowed!`}
                      disabled={busy || rowBusy}
                      onClick={() =>
                        onOAuth("mcpOAuthLogout", server.name, "mcp.loggedOut")
                      }
                    >
                      <LogOut size={14} />
                      {t("mcp.logout")}
                    </button>
                  )}
                <button
                  type="button"
                  className={`${btn} px-2.5 py-1.5 enabled:cursor-pointer disabled:cursor-not-allowed!`}
                  disabled={busy || !!oauthBusy}
                  title={t("mcp.testConnection")}
                  onClick={() => onTest(server.name)}
                >
                  {rowTesting ? (
                    <LoaderCircle size={14} className={SPIN} />
                  ) : (
                    <CubeIcon name="play" size={16} />
                  )}
                  {t("mcp.test")}
                </button>
                <button
                  type="button"
                  className={`${btn} px-2.5 py-1.5 enabled:cursor-pointer disabled:cursor-not-allowed!`}
                  disabled={busy || !!oauthBusy}
                  onClick={() => onToggle(server)}
                >
                  {server.enabled ? t("mcp.disable") : t("mcp.enable")}
                </button>
                <button
                  type="button"
                  className={`${btn} px-2.5 py-1.5 enabled:cursor-pointer disabled:cursor-not-allowed!`}
                  disabled={busy || !!oauthBusy}
                  onClick={() => onEdit(server)}
                >
                  <CubeIcon name="pencil" size={20} />
                  {t("mcp.edit")}
                </button>
                <button
                  type="button"
                  className={`${btnDanger} px-2.5 py-1.5 enabled:cursor-pointer disabled:cursor-not-allowed!`}
                  disabled={busy || !!oauthBusy}
                  aria-label={`${t("mcp.removeServer")} ${server.name}`}
                  onClick={() => onDelete(server.name)}
                >
                  <CubeIcon name="trash-bin" size={20} />
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
