import { useTranslation } from "react-i18next";
import { useState } from "react";
import { Button, Checkbox, Popover } from "@heroui/react";
import { modelIdentity } from "./usage-primitives";

export function UsageModelFilter({
  models,
  selected,
  loading,
  failed,
  onChange,
  onRetry,
}: {
  models: readonly string[];
  selected: readonly string[];
  loading: boolean;
  failed: boolean;
  onChange: (models: readonly string[]) => void;
  onRetry: () => void;
}) {
  const { t } = useTranslation(undefined, { keyPrefix: "usage" });
  const [open, setOpen] = useState(false);
  const options = [...new Set([...models, ...selected])].sort();
  const label =
    selected.length === 0
      ? t("allModels")
      : selected.length === 1
        ? modelIdentity(selected[0]).name
        : t("modelCount", { count: selected.length });
  return (
    <Popover isOpen={open} onOpenChange={setOpen}>
      <Button
        className="usage-model-filter usage-model-trigger"
        variant="ghost"
        aria-label={t("model")}
      >
        <span
          title={
            selected.length
              ? selected.map((model) => modelIdentity(model).name).join(", ")
              : t("allModels")
          }
        >
          {label}
        </span>
        <img
          src="./assets/usage/chevron-down.svg"
          alt=""
          width="20"
          height="20"
        />
      </Button>
      <Popover.Content
        className="usage-model-popover"
        placement="bottom start"
        offset={8}
      >
        <Popover.Dialog
          aria-label={t("models")}
          className="usage-model-options"
        >
          <Checkbox
            isSelected={selected.length === 0}
            onChange={() => onChange([])}
          >
            <Checkbox.Content
              data-usage-model-option="all"
              aria-label={t("allModels")}
            >
              <Checkbox.Control>
                <Checkbox.Indicator />
              </Checkbox.Control>
              <span>{t("allModels")}</span>
            </Checkbox.Content>
          </Checkbox>
          {options.map((model) => (
            <Checkbox
              key={model}
              isSelected={selected.includes(model)}
              onChange={(checked) =>
                onChange(
                  checked
                    ? [...new Set([...selected, model])].sort()
                    : selected.filter((value) => value !== model),
                )
              }
            >
              <Checkbox.Content
                data-usage-model-option={model}
                aria-label={modelIdentity(model).name}
              >
                <Checkbox.Control>
                  <Checkbox.Indicator />
                </Checkbox.Control>
                <span
                  className="usage-model-option-label"
                  title={modelIdentity(model).name}
                >
                  {modelIdentity(model).name}
                </span>
              </Checkbox.Content>
            </Checkbox>
          ))}
          {loading && <p role="status">{t("loadingModels")}</p>}
          {failed && (
            <div role="alert">
              {t("modelsFailed")}{" "}
              <button type="button" onClick={onRetry}>
                {t("retry")}
              </button>
            </div>
          )}
        </Popover.Dialog>
      </Popover.Content>
    </Popover>
  );
}
