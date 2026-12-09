import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, ListBox, SearchField } from "@heroui/react";
import { Header } from "react-aria-components";
import type { AppConfig } from "../../shared/model-config";
import { modelKey, modelPickerGroups } from "./ModelPickerModels";
import { ModelPickerIcon } from "./ModelPickerIcon";

type Model = AppConfig["models"][number];

/** Search is local UI. All selectable identities still come from the live catalog. */
export function WorkModelPickerModels({
  models,
  provider,
  modelId,
  disabled,
  placeholder,
  onSelect,
  onConfigure,
  onDismiss,
}: {
  models: AppConfig["models"];
  provider: string;
  modelId: string;
  disabled: boolean;
  placeholder?: string;
  onSelect: (model: Model) => Promise<void>;
  onConfigure?: () => void;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const container = scroll.current;
      const selected = container?.querySelector<HTMLElement>(
        '[role="option"][aria-selected="true"]',
      );
      if (!container || !selected) return;
      const bounds = container.getBoundingClientRect();
      const row = selected.getBoundingClientRect();
      if (row.top < bounds.top || row.bottom > bounds.bottom) {
        container.scrollTop += row.top - bounds.top - (bounds.height - row.height) / 2;
      }
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  const currentKey = JSON.stringify([provider, modelId]);
  const missing = Boolean(
    modelId && !models.some((model) => modelKey(model) === currentKey),
  );
  // A retained row is display-only, never an inferred replacement or save target.
  const retained: Model | null = missing
    ? {
        provider,
        id: modelId,
        name: modelId,
        providerLabel: models.find((model) => model.provider === provider)
          ?.providerLabel,
        reasoning: false,
      }
    : null;
  const groups = modelPickerGroups(retained ? [retained, ...models] : models);
  const term = query.trim().toLocaleLowerCase();
  const matching = groups
    .map((group) => ({
      ...group,
      models: group.models.filter((model) =>
        [model.name, model.id, group.label].some((label) =>
          label.toLocaleLowerCase().includes(term),
        ),
      ),
    }))
    .filter((group) => group.models.length > 0);
  const empty = models.length === 0;
  const noResults = Boolean(term && matching.length === 0);
  const clear = () => {
    setQuery("");
    input.current?.focus();
  };
  return (
    <div
      className="work-model-picker-panel"
      onKeyDownCapture={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onDismiss();
        }
      }}
    >
      <SearchField
        className="work-model-picker-search"
        aria-label={t("chat.composer.modelSearch")}
        value={query}
        onChange={setQuery}
        isDisabled={empty}
      >
        <SearchField.Group className="work-model-picker-search-row">
          <ModelPickerIcon name="search" work />
          <SearchField.Input
            ref={input}
            autoFocus={!empty}
            placeholder={t("chat.composer.modelSearch")}
            onKeyDown={(event) => {
              if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
              if (
                list.current?.querySelector(
                  '[role="option"]:not([aria-disabled="true"])',
                )
              ) {
                event.preventDefault();
                // Let React Aria initialize its collection focus, rather than
                // focusing a row behind the selection manager's back.
                list.current.focus();
              }
            }}
          />
          {query && (
            <SearchField.ClearButton
              className="work-model-picker-clear"
              aria-label={t("chat.composer.modelClearSearch")}
            >
              <ModelPickerIcon name="clear" work />
            </SearchField.ClearButton>
          )}
        </SearchField.Group>
      </SearchField>
      <div className="work-model-picker-divider" />
      <div ref={scroll} className="work-model-picker-scroll">
        {empty || noResults ? (
          <div className="work-model-picker-empty" role="status">
            <strong>
              {noResults
                ? t("chat.composer.modelNoResults")
                : (placeholder ?? t("chat.composer.modelNone"))}
            </strong>
            <span>
              {noResults
                ? t("chat.composer.modelNoResultsHint", { query: query.trim() })
                : t("chat.composer.modelEmptyHint")}
            </span>
            {empty && retained && (
              <span className="work-model-picker-retained">
                {retained.id} · {t("chat.composer.modelRetained")}
              </span>
            )}
            {noResults && (
              <Button
                variant="ghost"
                className="work-model-picker-clear-text"
                onPress={clear}
              >
                {t("chat.composer.modelClearSearch")}
              </Button>
            )}
          </div>
        ) : (
          <>
            {missing && !term && (
              <div className="work-model-picker-notice" role="status">
                <strong>{t("chat.composer.modelUnavailable")}</strong>
                <span>{t("chat.composer.modelUnavailableHint")}</span>
              </div>
            )}
            <ListBox
              ref={list}
              aria-label={t("chat.composer.modelAria")}
              className="work-model-picker-list"
              selectionMode="single"
              selectionBehavior="toggle"
              escapeKeyBehavior="none"
              selectedKeys={[currentKey]}
              disabledKeys={
                disabled
                  ? groups.flatMap((group) => group.models.map(modelKey))
                  : retained
                    ? [currentKey]
                    : []
              }
              onSelectionChange={(keys) => {
                if (keys === "all" || disabled) return;
                const selected =
                  models.find((model) => keys.has(modelKey(model))) ??
                  (keys.size === 0
                    ? models.find((model) => modelKey(model) === currentKey)
                    : undefined);
                if (selected) void onSelect(selected);
              }}
            >
              {matching.map((group) => (
                <ListBox.Section
                  id={group.id}
                  key={group.id}
                  className="work-model-picker-group"
                >
                  <Header className="work-model-picker-group-label">
                    {group.label}
                  </Header>
                  {group.models.map((model) => {
                    const selected = modelKey(model) === currentKey;
                    const unavailable = selected && missing;
                    return (
                      <ListBox.Item
                        id={modelKey(model)}
                        key={modelKey(model)}
                        textValue={model.name}
                        className="bos-context-menu-item work-model-picker-option"
                      >
                        <span className="work-model-picker-option-copy">
                          <span className="model-picker-option-label">
                            {model.name}
                          </span>
                          {unavailable && (
                            <span className="work-model-picker-retained">
                              {t("chat.composer.modelRetained")}
                            </span>
                          )}
                        </span>
                        {selected && <ModelPickerIcon name="check" work />}
                      </ListBox.Item>
                    );
                  })}
                </ListBox.Section>
              ))}
            </ListBox>
          </>
        )}
      </div>
      <div className="work-model-picker-divider" />
      <Button
        variant="ghost"
        className="work-model-picker-manage"
        isDisabled={!onConfigure || disabled}
        onPress={onConfigure}
      >
        {t("chat.composer.modelManage")}
      </Button>
    </div>
  );
}
