import { useTranslation } from "react-i18next";
import type { AppRoute } from "./router";

/** Keep route initialization out of the first-run welcome experience. */
export function RouteLoading({
  route,
  sidebarWidth,
  showSidebar,
}: {
  route: AppRoute;
  sidebarWidth: number;
  showSidebar: boolean;
}) {
  const { t } = useTranslation();
  const title =
    route.page === "settings"
      ? t(`settings.categories.${route.category}.label`)
      : route.page === "scheduled"
        ? t("scheduled.title")
        : "BosAgent";
  return (
    <div
      className="flex h-screen w-full overflow-hidden bg-background"
      data-testid="route-loading"
      data-loading-page={route.page}
      aria-busy="true"
    >
      {showSidebar && (
        <aside
          className="flex shrink-0 flex-col gap-6 bg-surface px-5 py-14"
          style={{ width: sidebarWidth }}
          aria-hidden="true"
        >
          <span className="text-[15px] font-semibold">
            {route.page === "settings" ? t("settings.title") : "BosAgent"}
          </span>
          <div className="h-10 rounded-lg bg-default/40" />
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-4 w-32 rounded bg-default/30" />
          ))}
        </aside>
      )}
      <main className="relative flex min-w-0 flex-1 flex-col px-10 pt-20">
        <h1 className="mb-6 mt-0 text-xl font-semibold">{title}</h1>
        <div className="flex max-w-3xl flex-col gap-6" aria-hidden="true">
          <div className="h-7 w-48 rounded bg-default/40" />
          <div className="h-4 w-72 max-w-full rounded bg-default/30" />
          <div className="mt-8 h-40 rounded-2xl border border-border bg-surface/50" />
        </div>
        <div className="absolute inset-x-6 bottom-10 flex flex-col items-center gap-3 text-center">
          <p className="m-0 text-sm text-muted" role="status">
            {t("app.startup.supporting")}
          </p>
        </div>
      </main>
    </div>
  );
}
