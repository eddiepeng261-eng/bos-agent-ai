import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { RefreshCw } from "lucide-react";

/**
 * 共享实时模型列表 (中转拉取与官方编辑弹窗共用)
 * 特点：
 * 1. 标题说明模型目录来源
 * 2. 超过 10 条时展示搜索框
 * 3. 选中条目高亮并带 Selected 标签
 */
export function ConnectionModelList({
  models,
  selectedId,
  onSelect,
  onRefresh,
  isRefreshing = false,
  disabled = false,
  testId = "relay-model-list",
  countKey = "onboarding.connect.relay.availableModels",
}: {
  models: readonly { id: string; name: string }[];
  /** 当前选中的模型 id (高亮) */
  selectedId?: string;
  onSelect: (id: string) => void;
  /** 编辑弹窗的重试入口 (展示刷新按钮) */
  onRefresh?: () => void;
  isRefreshing?: boolean;
  disabled?: boolean;
  testId?: string;
  countKey?: string;
}) {
  const { t } = useTranslation();
  const [search, setSearch] = useState("");
  useEffect(() => setSearch(""), [models]);
  if (models.length === 0) return null;
  const normalizedSearch = search.trim().toLocaleLowerCase();
  const filteredModels = models.filter((item) =>
    `${item.name} ${item.id}`.toLocaleLowerCase().includes(normalizedSearch),
  );
  return (
    <div className="mt-1 rounded-lg border border-ui-form-border bg-surface p-2">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-ui-form-muted">
          {t(countKey, { count: models.length })}
        </span>
        {onRefresh ? (
          <button
            type="button"
            aria-busy={isRefreshing}
            disabled={disabled || isRefreshing}
            onClick={onRefresh}
            className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-secondary transition-colors hover:text-ui-heading disabled:opacity-50 disabled:cursor-not-allowed! enabled:cursor-pointer"
          >
            <RefreshCw size={11} className={isRefreshing ? "animate-spin" : ""} />
            <span>{t("onboarding.connect.relay.fetchModels")}</span>
          </button>
        ) : (
          <span className="text-[10px] text-ui-form-muted">
            {t("onboarding.connect.relay.selectModelHint")}
          </span>
        )}
      </div>
      {models.length > 10 && (
        <input
          type="search"
          aria-label={t("onboarding.connect.relay.searchModels")}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder={t("onboarding.connect.relay.searchModels")}
          disabled={disabled || isRefreshing}
          autoComplete="off"
          spellCheck={false}
          className="mb-2 w-full rounded-md border border-ui-form-border bg-surface px-2.5 py-1.5 text-[12px] text-ui-heading placeholder-ui-placeholder focus-visible:border-focus focus:outline-none"
        />
      )}
      <div className="max-h-64 overflow-y-auto" data-testid={testId}>
        {filteredModels.length > 0 ? (
          filteredModels.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={selectedId === item.id}
              disabled={disabled}
              onClick={() => onSelect(item.id)}
              className={`flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-2 text-left text-[12px] transition-colors ${
                selectedId === item.id
                  ? "bg-selected text-ui-heading"
                  : "text-secondary hover:bg-hover"
              } enabled:cursor-pointer disabled:cursor-not-allowed!`}
            >
              <span className="min-w-0 flex-1 truncate">
                {item.name || item.id}
              </span>
              {item.name && item.name !== item.id && (
                <span className="min-w-0 flex-1 truncate text-[10px] text-ui-form-muted">
                  {item.id}
                </span>
              )}
              {selectedId === item.id && (
                <span className="shrink-0 text-[10px] font-medium text-ui-link">
                  {t("onboarding.connect.relay.selectedModel")}
                </span>
              )}
            </button>
          ))
        ) : (
          <p className="px-2.5 py-3 text-center text-[11px] text-ui-form-muted">
            {t("onboarding.connect.relay.noModelsFound")}
          </p>
        )}
      </div>
    </div>
  );
}
