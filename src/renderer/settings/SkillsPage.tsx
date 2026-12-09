import { useEffect, useMemo, useRef, useState } from "react";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Check, ScanSearch, FolderOpen } from "lucide-react";
import { MARKET_SCENES, isMarketScene } from "../../shared/market";
import type {
  SkillCatalogItemView,
  SkillCommand,
  SkillEntryView,
  SkillScanView,
} from "../../shared/skills";
import { desktopApi } from "../desktop-api";
import {
  installedSkillsOptions,
  skillCatalogOptions,
  refreshSkills,
} from "./skills-queries";
import { SettingsSearch, SettingsSelect } from "./components/SettingsPrimitives";
import { SkillImportDialog } from "./SkillImportDialog";
import { SkillDetailDialog } from "./SkillDetailDialog";
import { SkillCards } from "./SkillCards";
import { SkillCatalogRows } from "./SkillCatalogRows";
import { skillIcon } from "./skill-icons";

type SkillCategory = "all" | (typeof MARKET_SCENES)[number];
type SkillImportTarget = {
  scope: "global" | "project";
  sessionId?: string;
  projectPath?: string;
};
type SkillPageOperation =
  | { action: "install"; slug: string }
  | { action: "setEnabled" | "remove" | "scan" | "import" };
const categories: readonly SkillCategory[] = ["all", ...MARKET_SCENES];
const emptyInstalled: readonly SkillEntryView[] = [];
const emptyCatalog: readonly SkillCatalogItemView[] = [];
export function SkillsPage({
  sessionId,
  hasWorkspace = false,
  projectPath,
}: {
  sessionId?: string;
  hasWorkspace?: boolean;
  projectPath?: string;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [view, setView] = useState<"installed" | "discover">("discover");
  const [category, setCategory] = useState<SkillCategory>("all");
  const [status, setStatus] = useState<"all" | "enabled" | "disabled">("all");
  const [query, setQuery] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [scan, setScan] = useState<{
    result: SkillScanView;
    target: SkillImportTarget;
  } | null>(null);
  const [mode, setMode] = useState<"copy" | "reference">("copy");
  const [scope, setScope] = useState<"global" | "project">("global");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [detailId, setDetailId] = useState<string | null>(null);
  const [pending, setPending] = useState<SkillPageOperation | null>(null);
  const busy = pending !== null;
  const installingSlug = pending?.action === "install" ? pending.slug : undefined;
  const operation = useRef<string | null>(null);
  const loadMore = useRef<HTMLDivElement>(null);
  const cancelled = useRef(false);
  const installedQuery = useQuery(installedSkillsOptions());
  const catalogQuery = useInfiniteQuery({
    ...skillCatalogOptions(category === "all" ? null : category),
    enabled: view === "discover",
  });
  const installed = installedQuery.data?.entries ?? emptyInstalled;
  const catalog = useMemo(
    () =>
      catalogQuery.data?.pages.flatMap((page) => page.items) ?? emptyCatalog,
    [catalogQuery.data],
  );
  const { fetchNextPage, hasNextPage, isFetching, isFetchNextPageError } =
    catalogQuery;
  useEffect(() => {
    const target = loadMore.current;
    if (
      view !== "discover" ||
      !target ||
      !hasNextPage ||
      isFetching ||
      isFetchNextPageError
    )
      return;
    const scroll = target.closest(".settings-scroll");
    if (!scroll) return;
    let requested = false;
    const check = () => {
      if (
        !requested &&
        scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight <= 200
      ) {
        requested = true;
        void fetchNextPage();
      }
    };
    scroll.addEventListener("scroll", check, { passive: true });
    const observer = new ResizeObserver(check);
    observer.observe(scroll);
    if (target.parentElement) observer.observe(target.parentElement);
    check();
    return () => {
      scroll.removeEventListener("scroll", check);
      observer.disconnect();
    };
  }, [
    view,
    category,
    hasNextPage,
    isFetching,
    isFetchNextPageError,
    fetchNextPage,
  ]);
  const targetInstalled = useMemo(
    () =>
      installed.filter((entry) =>
        scope === "global"
          ? entry.scope === "global"
          : entry.projectPath === projectPath,
      ),
    [installed, scope, projectPath],
  );
  const detailItem = (view === "installed" ? installed : catalog).find(
    (item) => item.id === detailId,
  );
  const installedItem = (item: SkillCatalogItemView) =>
    installed.find((entry) => entry.id === item.id) ??
    targetInstalled.find((entry) => entry.source === item.source);
  const entries = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    return (view === "installed" ? installed : catalog).filter((item) => {
      const saved =
        view === "installed"
          ? installed.find((entry) => entry.id === item.id)
          : targetInstalled.find((entry) => entry.source === item.source);
      return (
        (view !== "discover" || !saved) &&
        (view !== "discover" ||
          category === "all" ||
          item.category === category) &&
        (view !== "installed" ||
          status === "all" ||
          (status === "enabled" ? saved?.enabled : !saved?.enabled)) &&
        (!term ||
          `${item.name} ${item.description} ${item.source} ${item.included.join(" ")}`
            .toLocaleLowerCase()
            .includes(term))
      );
    });
  }, [category, installed, catalog, query, status, view, targetInstalled]);
  const showsInstallingCard =
    installingSlug !== undefined &&
    view === "discover" &&
    entries.some((item) => item.id === installingSlug);
  const showWorkingNotice =
    busy &&
    !scan &&
    pending.action !== "scan" &&
    pending.action !== "setEnabled" &&
    !showsInstallingCard &&
    (!installingSlug || operation.current);
  const activeQuery = view === "installed" ? installedQuery : catalogQuery;
  const categoryLabel = (id: string) =>
    id === "all"
      ? t("skills.category.all")
      : isMarketScene(id)
        ? t(`market.sceneLabels.${id}`)
        : t("skills.localSource");
  async function perform(
    command: Extract<SkillCommand, { action: "install" | "setEnabled" | "remove" }>,
    success = "",
  ) {
    if (busy) return;
    setPending(command);
    setError("");
    setNotice("");
    cancelled.current = false;
    if (command.action === "install")
      operation.current = command.operationId;
    try {
      await desktopApi().skills(command);
      if (success) setNotice(success);
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : t("skills.operationFailed"),
      );
    } finally {
      operation.current = null;
      try {
        await refreshSkills(client);
      } finally {
        setPending(null);
      }
    }
  }
  function cancelOperation() {
    const operationId = operation.current;
    if (!operationId) return;
    cancelled.current = true;
    void desktopApi().skills({ action: "cancel", operationId }).catch(() => {});
  }
  async function scanLocal(chooseFolder = false) {
    if (busy) return;
    const target = scan?.target ?? { scope, sessionId, projectPath };
    setPending({ action: "scan" });
    try {
      const result = await desktopApi().skills({
        action: "scan",
        sessionId: target.sessionId,
        chooseFolder,
      });
      if (!result.scan) return;
      setError("");
      setNotice("");
      if (!scan) setMode("copy");
      setScan({ result: result.scan, target });
      const candidates = result.scan.candidates;
      setSelected(new Set(candidates.length === 1 ? [candidates[0]!.id] : []));
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : t("skills.operationFailed"),
      );
    } finally {
      setPending(null);
    }
  }
  async function importSelected() {
    if (busy || !scan || !selected.size) return;
    setPending({ action: "import" });
    setError("");
    setNotice("");
    cancelled.current = false;
    const operationId = crypto.randomUUID();
    operation.current = operationId;
    let count = 0;
    try {
      for (const candidate of scan.result.candidates.filter((item) =>
        selected.has(item.id),
      )) {
        if (cancelled.current) break;
        const current = await desktopApi().skills({ action: "list" });
        if (!current.snapshot) throw new Error(t("skills.operationFailed"));
        if (cancelled.current) break;
        await desktopApi().skills({
          action: "import",
          candidateId: candidate.id,
          mode,
          scope: scan.target.scope,
          sessionId: scan.target.sessionId,
          revision: current.snapshot.revision,
          operationId,
        });
        count++;
        // Only remove confirmed successes from this scan. Failed and unattempted
        // candidates remain selected so a partial batch can be retried.
        setScan((current) => {
          if (!current) return null;
          const candidates = current.result.candidates.filter(
            (item) => item.id !== candidate.id,
          );
          return candidates.length
            ? { ...current, result: { ...current.result, candidates } }
            : null;
        });
        setSelected((current) => {
          const next = new Set(current);
          next.delete(candidate.id);
          return next;
        });
        setNotice(t("skills.importedCount", { count }));
      }
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : t("skills.operationFailed"),
      );
    } finally {
      operation.current = null;
      setPending(null);
      await refreshSkills(client);
    }
  }
  function installSkill(item: SkillCatalogItemView) {
    if (!installedQuery.data) return;
    void perform(
      {
        action: "install",
        slug: item.id,
        revision: installedQuery.data.revision,
        scope,
        sessionId,
        operationId: crypto.randomUUID(),
      },
      t("skills.installedNotice", { name: item.name }),
    );
  }
  function toggleEnabled(id: string) {
    const entry = installed.find((item) => item.id === id);
    if (entry && installedQuery.data)
      void perform({
        action: "setEnabled",
        id,
        enabled: !entry.enabled,
        revision: installedQuery.data.revision,
      });
  }
  function removeSkill(id: string) {
    if (installedQuery.data)
      void perform(
        { action: "remove", id, revision: installedQuery.data.revision },
        t("skills.removedNotice"),
      );
  }
  const locked = busy || installedQuery.isFetching || installedQuery.isError;
  const collectionEmpty = view === "installed" && installed.length === 0;
  function changeView(next: "discover" | "installed") {
    setView(next);
    setCategory("all");
    setDetailId(null);
    setStatus("all");
    setQuery("");
    setNotice("");
  }
  return (
    <section
      className={`skills-page${view === "discover" ? " skills-discover" : ""}`}
      data-testid="skills-page"
    >
      <div
        className="skills-main-tabs"
        role="tablist"
        aria-label={t("skills.views")}
      >
        {(["discover", "installed"] as const).map((id) => (
          <button
            key={id}
            role="tab"
            aria-selected={view === id}
            data-testid={`skills-view-${id}`}
            disabled={pending?.action === "scan"}
            onClick={() => changeView(id)}
          >
            <span>{t(`skills.${id}`)}</span>
            {id === "installed" && (
              <span className="skills-tab-count">· {installed.length}</span>
            )}
          </button>
        ))}
      </div>

      <div className="skills-toolbar">
        <SettingsSearch
          className="skills-search"
          value={query}
          onChange={setQuery}
          label={t("skills.search")}
          placeholder={t(
            view === "discover"
              ? "skills.searchRemote"
              : "skills.searchInstalled",
          )}
          clearLabel={t("skills.clearSearch")}
          testId="skills-search"
        />
        {view === "discover" ? (
          <div className="skills-toolbar-actions">
            <div className="skills-scope-select">
              <SettingsSelect
                label={t("skills.scopeLabel")}
                value={scope}
                disabled={busy}
                options={[
                  { id: "global", label: t("skills.scopeGlobal") },
                  ...(hasWorkspace
                    ? [{ id: "project", label: t("skills.scopeProject") }]
                    : []),
                ]}
                onChange={(value) => {
                  if (value === "global" || value === "project") setScope(value);
                }}
              />
            </div>
            <button
              className="skills-secondary-button"
              type="button"
              aria-disabled={busy}
              onClick={() => void scanLocal()}
            >
              <ScanSearch size={15} />
              {t("skills.scanLocal")}
            </button>
            <button
              className="skills-primary-button"
              type="button"
              aria-disabled={busy}
              onClick={() => void scanLocal(true)}
            >
              <FolderOpen size={15} />
              {t("skills.importLocal")}
            </button>
          </div>
        ) : (
          <div
            className="skills-status-filter"
            role="tablist"
            aria-label={t("skills.statusFilter")}
          >
            {(["all", "enabled", "disabled"] as const).map((id) => (
              <button
                key={id}
                role="tab"
                aria-selected={status === id}
                onClick={() => setStatus(id)}
              >
                {t(`skills.status.${id}`)}
              </button>
            ))}
          </div>
        )}
      </div>

      {scan && (
        <SkillImportDialog
          scan={scan.result}
          scope={scan.target.scope}
          projectPath={scan.target.projectPath}
          mode={mode}
          setMode={setMode}
          selected={selected}
          setSelected={setSelected}
          pending={
            pending?.action === "scan" || pending?.action === "import"
              ? pending.action
              : undefined
          }
          error={error}
          notice={notice}
          choose={() => void scanLocal(true)}
          importSelected={() => void importSelected()}
          cancel={cancelOperation}
          close={() => {
            setScan(null);
            setError("");
          }}
        />
      )}

      {view === "discover" && (
        <div
          className="skills-category-tabs"
          role="tablist"
          aria-label={t("skills.categories")}
        >
          {categories.map((id) => (
            <button
              key={id}
              role="tab"
              aria-selected={category === id}
              onClick={() => {
                setCategory(id);
              }}
            >
              {categoryLabel(id)}
            </button>
          ))}
        </div>
      )}

      {view === "installed" && (
        <div className="skills-results-heading">
          <div>
            <h3>{t("skills.installedHeading")}</h3>
            <p>{t("skills.installedSubheading")}</p>
          </div>
          <span>{t("skills.resultCount", { count: entries.length })}</span>
        </div>
      )}

      {notice && !scan && (
        <div className="skills-notice" role="status">
          <Check size={15} />
          {notice}
        </div>
      )}

      {((error && !scan) || activeQuery.isError) && (
        <div role="alert" className="skills-notice">
          {(!scan && error) || String(activeQuery.error)}{" "}
          <button
            type="button"
            onClick={() => {
              setError("");
              if (view === "discover" && catalogQuery.isFetchNextPageError)
                void catalogQuery.fetchNextPage();
              else void activeQuery.refetch();
            }}
          >
            {t("skills.retry")}
          </button>
        </div>
      )}
      {showWorkingNotice && (
        <div
          role={installingSlug ? undefined : "status"}
          className="skills-notice"
        >
          {!installingSlug && t("skills.working")}
          {operation.current && (
            <button type="button" onClick={cancelOperation}>
              {t("skills.cancel")}
            </button>
          )}
        </div>
      )}
      {activeQuery.isPending ? (
        <div role="status" className="skills-empty">
          {t(
            activeQuery.fetchStatus === "paused"
              ? "skills.offline"
              : "skills.loading",
          )}
        </div>
      ) : activeQuery.isError && !activeQuery.data ? null : collectionEmpty ? (
        <div className="skills-empty skills-collection-empty">
          <strong>{t("settingsSurface.skillsCollectionEmpty")}</strong>
          <span>{t("settingsSurface.skillsCollectionHint")}</span>
          <button
            type="button"
            className="skills-secondary-button"
            onClick={() => changeView("discover")}
          >
            {t("settingsSurface.skillsBrowse")}
          </button>
        </div>
      ) : entries.length === 0 ? (
        <div className="skills-empty">
          <div>
            <img src="./assets/settings-skills-empty.svg" alt="" />
          </div>
          <strong>{t("skills.noResults")}</strong>
          <span>{t("skills.noResultsHint")}</span>
        </div>
      ) : view === "discover" ? (
        <SkillCatalogRows
          entries={entries}
          installingSlug={installingSlug}
          onCancelInstall={operation.current ? cancelOperation : undefined}
          installedItem={installedItem}
          onToggle={toggleEnabled}
          onRemove={removeSkill}
          locked={locked}
          categoryLabel={categoryLabel}
          onDetail={setDetailId}
          onInstall={installSkill}
        />
      ) : (
        <SkillCards
          entries={entries}
          installedItem={installedItem}
          locked={locked}
          categoryLabel={categoryLabel}
          onDetail={setDetailId}
          onToggle={toggleEnabled}
          onRemove={removeSkill}
          onInstall={installSkill}
        />
      )}

      {view === "discover" && catalogQuery.data && (
        <div ref={loadMore} data-testid="skills-load-more">
          {catalogQuery.isFetchingNextPage && (
            <div role="status" className="skills-empty">
              {t("skills.loading")}
            </div>
          )}
        </div>
      )}
      {detailItem && (
        <SkillDetailDialog
          key={detailItem.id}
          revision={installedQuery.data?.revision ?? null}
          entry={detailItem}
          saved={installedItem(detailItem)}
          Icon={skillIcon(detailItem.category)}
          category={categoryLabel(detailItem.category)}
          locked={locked}
          close={() => setDetailId(null)}
          action={() => {
            const saved = installedItem(detailItem);
            if (saved) toggleEnabled(saved.id);
            else installSkill(detailItem);
            setDetailId(null);
          }}
        />
      )}
    </section>
  );
}
