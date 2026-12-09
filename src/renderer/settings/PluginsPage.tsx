import { FigmaSettingsPage } from "../figma/FigmaSettingsPage";
import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { figmaConnectionQueryOptions } from "../figma/queries";
import { Dropdown } from "@heroui/react";
import { CubeIcon } from "../ui/CubeIcon";
import { RefreshCw } from "lucide-react";
import { btnIcon } from "../ui";
import {
  SettingsPageHeader,
  SettingsSearch,
} from "./components/SettingsPrimitives";
import "./PluginsPage.css";

export function PluginsPage({ navigation }: { navigation: ReactNode }) {
  const [configuring, setConfiguring] = useState(false);
  const onConfigureFigma = () => setConfiguring(true);
  const { t } = useTranslation();
  const text = (key: string) => t(`settingsSurface.plugins.${key}`);
  const [search, setSearch] = useState("");
  const [view, setView] = useState<"discover" | "installed">("discover");
  const connection = useQuery(figmaConnectionQueryOptions());
  const configured = connection.data?.configured === true;
  const searchTerm = search.trim().toLocaleLowerCase();
  const showFigma =
    (view === "discover" || configured) &&
    `Figma ${text("figma")}`.toLocaleLowerCase().includes(searchTerm);
  return (
    <div className="plugins-page" data-testid="settings-plugins-page">
      {configuring && (
        <FigmaSettingsPage onClose={() => setConfiguring(false)} />
      )}
      <SettingsPageHeader
        title={t("settingsSurface.integrations")}
        description={t("settingsSurface.pluginsDescription")}
        action={
          <div className="integrations-header-actions">
            <SettingsSearch
              label={text("search")}
              value={search}
              onChange={setSearch}
            />
            <button
              type="button"
              className={btnIcon}
              aria-label={text("refresh")}
              title={text("refresh")}
              disabled={connection.isFetching}
              onClick={() => void connection.refetch()}
            >
              <RefreshCw size={16} aria-hidden="true" />
            </button>
          </div>
        }
      />
      {navigation}
      <div
        className="integrations-tabs"
        role="tablist"
        aria-label={text("collection")}
      >
        {(["discover", "installed"] as const).map((id) => (
          <button
            type="button"
            key={id}
            role="tab"
            aria-selected={view === id}
            onClick={() => setView(id)}
          >
            {text(id)}
            {id === "installed" && connection.data
              ? ` · ${configured ? 1 : 0}`
              : ""}
          </button>
        ))}
      </div>
      {connection.isPending && (
        <p role="status" className="settings-supporting-copy">
          {text("loading")}
        </p>
      )}
      {connection.isError && (
        <div role="alert" className="plugins-feedback">
          <p>{text("loadFailed")}</p>
          <button
            type="button"
            className="btn"
            onClick={() => void connection.refetch()}
          >
            {text("retry")}
          </button>
        </div>
      )}
      {showFigma && (
        <section>
          <h2 className="plugins-heading">{text("daily")}</h2>
          <div className="plugins-grid">
            <article className="plugins-card">
              <span className="plugins-brand">
                <img src="./assets/settings-v2/figma.svg" alt="" />
              </span>
              <div className="plugins-copy">
                <h3>Figma</h3>
                <p title={text("figma")}>{text("figma")}</p>
              </div>
              {configured ? (
                <Dropdown>
                  <Dropdown.Trigger
                    className="plugins-action plugins-action-icon"
                    aria-label={text("manageFigma")}
                  >
                    <CubeIcon name="ellipsis" size={20} />
                  </Dropdown.Trigger>
                  <Dropdown.Popover placement="bottom end">
                    <Dropdown.Menu aria-label={text("manageFigma")}>
                      <Dropdown.Item
                        id="manage"
                        textValue={text("manageFigma")}
                        onAction={onConfigureFigma}
                      >
                        {text("manageFigma")}
                      </Dropdown.Item>
                    </Dropdown.Menu>
                  </Dropdown.Popover>
                </Dropdown>
              ) : (
                <button
                  type="button"
                  className="plugins-action plugins-action-icon"
                  aria-label={text("connectFigma")}
                  title={text("connectFigma")}
                  onClick={onConfigureFigma}
                >
                  <CubeIcon name="plus" size={20} />
                </button>
              )}
            </article>
          </div>
        </section>
      )}
      {!showFigma && !connection.isPending && !connection.isError && (
        <p className="plugins-empty" role="status">
          {text(searchTerm ? "noResults" : "empty")}
        </p>
      )}
    </div>
  );
}
