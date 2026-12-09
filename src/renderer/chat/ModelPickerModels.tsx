import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, ListBox } from "@heroui/react";
import type { AppConfig } from "../../shared/model-config";
import {
  BUILTIN_API_PROVIDERS,
  OAUTH_PROVIDERS,
} from "../../shared/provider-catalog";
import { ModelPickerIcon } from "./ModelPickerIcon";

type Model = AppConfig["models"][number];
export const modelKey = (model: Model) =>
  JSON.stringify([model.provider, model.id]);

export function modelPickerGroups(models: Model[]) {
  return [...new Set(models.map((model) => model.provider))].map((id) => ({
    id,
    label:
      models.find((model) => model.provider === id)?.providerLabel ??
      BUILTIN_API_PROVIDERS[id]?.name ??
      OAUTH_PROVIDERS[id]?.name ??
      id,
    models: models.filter((model) => model.provider === id),
  }));
}

/** Provider IDs identify saved connections; labels are display data, never keys. */
export function ModelPickerModels({
  models,
  provider,
  modelId,
  disabled,
  placeholder,
  onSelect,
}: {
  models: AppConfig["models"];
  provider: string;
  modelId: string;
  disabled: boolean;
  placeholder?: string;
  onSelect: (model: Model) => Promise<void>;
}) {
  const { t } = useTranslation();
  const groupId = useId();
  const [expanded, setExpanded] = useState<string | null>(
    models.some((model) => model.provider === provider)
      ? provider
      : (models[0]?.provider ?? null),
  );
  const groups = modelPickerGroups(models);
  const multi = groups.length > 1;
  const list = (items: Model[], label: string) => (
    <ListBox
      aria-label={label}
      className="model-picker-list"
      selectionMode="single"
      escapeKeyBehavior="none"
      autoFocus
      selectedKeys={[JSON.stringify([provider, modelId])]}
      disabledKeys={disabled ? items.map(modelKey) : []}
      onSelectionChange={(keys) => {
        if (keys === "all" || disabled) return;
        const selected =
          items.find((item) => keys.has(modelKey(item))) ??
          (keys.size === 0
            ? items.find(
                (item) => item.provider === provider && item.id === modelId,
              )
            : undefined);
        if (selected) void onSelect(selected);
      }}
      renderEmptyState={() => (
        <span className="model-picker-empty">
          {placeholder ?? t("chat.composer.modelNone")}
        </span>
      )}
    >
      {items.map((item) => (
        <ListBox.Item
          id={modelKey(item)}
          key={modelKey(item)}
          textValue={item.name}
          className="bos-context-menu-item model-picker-option"
        >
          <span className="model-picker-option-label">{item.name}</span>
          {item.provider === provider && item.id === modelId && (
            <ModelPickerIcon name={multi ? "check" : "check-single"} />
          )}
        </ListBox.Item>
      ))}
    </ListBox>
  );
  return (
    <div className="model-picker-model-panel">
      <div className="model-picker-heading">
        <span>{t("chat.composer.modelSelect")}</span>
        {multi && (
          <span className="model-picker-helper">
            {t("chat.composer.modelGroups", { count: groups.length })}
          </span>
        )}
      </div>
      {multi ? (
        <div className="model-picker-groups">
          {groups.map((group, index) => {
            const open = expanded === group.id;
            const id = `${groupId}-${index}`;
            return (
              <div className="model-picker-group" key={group.id}>
                <Button
                  variant="ghost"
                  className="model-picker-group-trigger"
                  aria-expanded={open}
                  aria-controls={open ? id : undefined}
                  onPress={() => setExpanded(open ? null : group.id)}
                >
                  <span>
                    {group.label} · {group.models.length}
                  </span>
                  <ModelPickerIcon
                    name={open ? "chevron-up" : "chevron-down"}
                  />
                </Button>
                {open && (
                  <div id={id} className="model-picker-group-models">
                    {list(group.models, group.label)}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <>
          <div className="model-picker-connection-heading">
            <span>{groups[0]?.label ?? t("chat.composer.expertNone")}</span>
            <span className="model-picker-helper">
              {t("auth.availableModels")}
            </span>
          </div>
          {list(models, t("chat.composer.modelAria"))}
        </>
      )}
    </div>
  );
}
