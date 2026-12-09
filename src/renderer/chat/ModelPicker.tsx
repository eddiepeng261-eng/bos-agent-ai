import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Popover, Slider } from "@heroui/react";
import { uiMotionStyle, useUiReducedMotion } from "../ui/motion";
import { ModelPickerPanel } from "./ModelPickerPanel";
import { CubeIcon } from "../ui/CubeIcon";
import {
  effectiveThinking,
  supportedThinkingLevels,
} from "../../shared/model-config";
import type { AppConfig, ThinkingLevel } from "../../shared/model-config";
import { WorkspaceIcon } from "../WorkspaceIcon";
import { ModelPickerModels } from "./ModelPickerModels";
import { WorkModelPickerModels } from "./WorkModelPickerModels";
import { ModelPickerIcon } from "./ModelPickerIcon";
import { ModelEffortPixels } from "./ModelEffortPixels";

/** Values come from the owning config/session snapshot; only interaction is local. */
export function ModelPicker({
  models,
  provider,
  modelId,
  thinking = "off",
  defaultThinking = "off",
  disabled = false,
  thinkingDisabled = false,
  placeholder,
  chat = false,
  onOpen,
  onSelectModel,
  onSelectThinking,
  onPendingChange,
  onConfigure,
}: {
  models: AppConfig["models"];
  provider: string;
  modelId: string;
  thinking?: ThinkingLevel;
  defaultThinking?: ThinkingLevel;
  disabled?: boolean;
  thinkingDisabled?: boolean;
  placeholder?: string;
  chat?: boolean;
  onOpen?: () => void;
  onSelectModel: (provider: string, model: string) => Promise<unknown>;
  onSelectThinking?: (level: ThinkingLevel) => Promise<unknown>;
  onPendingChange?: (pending: boolean) => void;
  onConfigure?: () => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [panel, setPanel] = useState<"effort" | "models">("effort");
  const [pending, setPending] = useState(false);
  const [modelPreview, setModelPreview] = useState<{
    provider: string;
    id: string;
  } | null>(null);
  const inFlight = useRef(false);
  const model = models.find(
    (item) => item.provider === provider && item.id === modelId,
  );
  const levels = supportedThinkingLevels(model);
  const value = effectiveThinking(thinking, levels);
  const hasThinking = Boolean(model && levels.length > 1 && onSelectThinking);
  const label =
    model?.name ??
    (!chat && models.length > 0 && modelId ? modelId : undefined) ??
    placeholder ??
    t("chat.composer.modelPlaceholder");
  const thinkingLabel = hasThinking
    ? t(`settingsSurface.thinking_${value}`)
    : null;
  const effortModel = modelPreview
    ? models.find(
        (item) =>
          item.provider === modelPreview.provider &&
          item.id === modelPreview.id,
      )
    : model;
  const effortLevels = supportedThinkingLevels(effortModel);
  const effortValue = effectiveThinking(thinking, effortLevels);
  useEffect(() => {
    if (modelPreview?.provider === provider && modelPreview.id === modelId)
      setModelPreview(null);
  }, [modelPreview, provider, modelId]);
  const blocked = disabled || pending;
  const run = async (command: () => Promise<unknown>) => {
    if (disabled || inFlight.current) return false;
    inFlight.current = true;
    setPending(true);
    onPendingChange?.(true);
    try {
      await command();
      return true;
    } catch {
      // The owning command reports the failure; retain the authoritative value.
      return false;
    } finally {
      inFlight.current = false;
      setPending(false);
      onPendingChange?.(false);
    }
  };
  const selectThinking = async (level: ThinkingLevel) => {
    if (
      disabled ||
      thinkingDisabled ||
      modelPreview ||
      inFlight.current ||
      !onSelectThinking
    )
      return false;
    if (level === value) return true;
    return run(() => onSelectThinking(level));
  };
  const multi = new Set(models.map((item) => item.provider)).size > 1;
  const ModelsPanel = chat ? ModelPickerModels : WorkModelPickerModels;
  return (
    <div
      className={`${chat ? "chat-model" : "composer-model"} model-picker`}
      title={`${label}${thinkingLabel ? ` · ${thinkingLabel}` : ""}`}
      aria-busy={pending || Boolean(modelPreview) || undefined}
    >
      <Popover
        isOpen={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) {
            setPanel("effort");
            onOpen?.();
          }
        }}
      >
        <Button
          variant="ghost"
          className={`workspace-select-trigger model-picker-trigger${chat ? "" : " work-model-picker-trigger"}`}
          aria-label={`${t("chat.composer.modelAria")}: ${label}${thinkingLabel ? ` · ${thinkingLabel}` : ""}`}
          aria-haspopup="dialog"
          aria-expanded={open}
          isDisabled={disabled}
        >
          {!chat && (
            <CubeIcon
              name="cpu"
              className="composer-model-compact-icon"
              size={16}
              aria-hidden="true"
            />
          )}
          <span className="select__value model-picker-value">
            <span className="model-picker-name">{label}</span>
            {!chat && thinkingLabel && (
              <span className="work-model-picker-level">{thinkingLabel}</span>
            )}
          </span>
          {chat ? (
            <WorkspaceIcon name="chevron" chat />
          ) : (
            <ModelPickerIcon name="chevron-down" work />
          )}
        </Button>
        <Popover.Content
          style={uiMotionStyle}
          placement="top end"
          offset={8}
          className={`bos-context-menu model-picker-popover${chat ? "" : panel === "effort" ? " model-picker-work" : " work-model-picker"} model-picker-${panel}${panel === "models" ? (multi ? " model-picker-multi" : " model-picker-single") : ""}`}
        >
          <Popover.Dialog aria-label={t("chat.composer.modelAria")}>
            <ModelPickerPanel panel={panel} disabled={chat}>
              {panel === "models" ? (
                <ModelsPanel
                  models={models}
                  provider={provider}
                  modelId={modelId}
                  disabled={blocked}
                  placeholder={placeholder}
                  onDismiss={() => setOpen(false)}
                  onConfigure={
                    onConfigure
                      ? () => {
                          setOpen(false);
                          onConfigure();
                        }
                      : undefined
                  }
                  onSelect={async (selected) => {
                    if (blocked || inFlight.current) return;
                    if (
                      selected.provider === provider &&
                      selected.id === modelId
                    ) {
                      setPanel("effort");
                      return;
                    }
                    setModelPreview({
                      provider: selected.provider,
                      id: selected.id,
                    });
                    setPanel("effort");
                    if (
                      !(await run(() =>
                        onSelectModel(selected.provider, selected.id),
                      ))
                    ) {
                      setModelPreview(null);
                      setPanel("models");
                    }
                  }}
                />
              ) : (
                <ModelEffort
                  work={!chat}
                  open={open}
                  key={JSON.stringify([effortModel?.provider, effortModel?.id])}
                  levels={effortLevels}
                  value={effortValue}
                  label={effortModel?.name ?? label}
                  hasThinking={Boolean(
                    effortModel && effortLevels.length > 1 && onSelectThinking,
                  )}
                  disabled={disabled || thinkingDisabled}
                  saving={pending || Boolean(modelPreview)}
                  onSelect={selectThinking}
                  onReset={() =>
                    selectThinking(effectiveThinking(defaultThinking, levels))
                  }
                  onModels={() => setPanel("models")}
                />
              )}
            </ModelPickerPanel>
          </Popover.Dialog>
        </Popover.Content>
      </Popover>
    </div>
  );
}

function ModelEffort({
  work,
  open,
  levels,
  value,
  label,
  hasThinking,
  disabled,
  saving,
  onSelect,
  onReset,
  onModels,
}: {
  work: boolean;
  open: boolean;
  levels: ThinkingLevel[];
  value: ThinkingLevel;
  label: string;
  hasThinking: boolean;
  disabled: boolean;
  saving: boolean;
  onSelect: (level: ThinkingLevel) => Promise<boolean>;
  onReset: () => Promise<boolean>;
  onModels: () => void;
}) {
  const { t } = useTranslation();
  const [dragging, setDragging] = useState(false);
  // A drag preview is local UI; only the command owner's snapshot commits a level.
  const [preview, setPreview] = useState<{
    level: ThinkingLevel;
    submitted?: boolean;
  } | null>(null);
  const index = levels.indexOf(preview?.level ?? value);
  const reduced = useUiReducedMotion();
  const displayedLevel = levels[index];
  const previousLevel = useRef(displayedLevel);
  const [titleEntering, setTitleEntering] = useState(false);
  useLayoutEffect(() => {
    setTitleEntering(
      previousLevel.current !== displayedLevel && work && !dragging && !reduced,
    );
    previousLevel.current = displayedLevel;
  }, [displayedLevel, work, dragging, reduced]);
  const awaitingSnapshot = Boolean(
    preview?.submitted && preview.level !== value,
  );
  const savingSelection = saving || awaitingSnapshot;
  // Command completion can precede the Query observer's committed snapshot.
  // Keep the interaction preview until that snapshot confirms it, or saving fails.
  useEffect(() => {
    if (preview?.level === value) setPreview(null);
  }, [preview, value]);
  return (
    <div
      className="model-picker-effort-panel"
      data-saving={savingSelection || undefined}
    >
      <div className="model-picker-effort-heading">
        <span aria-hidden="true" />
        <span
          key={levels[index]}
          className={titleEntering ? "model-picker-effort-label" : undefined}
          onAnimationEnd={() => setTitleEntering(false)}
        >
          {hasThinking
            ? t(`settingsSurface.thinking_${levels[index]}`)
            : t("chat.composer.modelSelect")}
        </span>
        {hasThinking ? (
          <Button
            isIconOnly
            variant="ghost"
            className="model-picker-reset"
            aria-label={t("chat.composer.thinkingReset")}
            isDisabled={disabled || savingSelection}
            onPress={() => void onReset()}
          >
            <ModelPickerIcon name={work ? "effort-reset" : "reset"} />
          </Button>
        ) : (
          <span />
        )}
      </div>
      <Button
        variant="ghost"
        className="model-picker-model-link"
        data-testid="model-picker-models"
        isDisabled={saving}
        onPress={onModels}
      >
        <span>{label}</span>
        <ModelPickerIcon name={work ? "effort-chevron" : "model-chevron"} />
      </Button>
      {hasThinking && (
        <Slider
          className="model-picker-slider"
          aria-label={`${t("settingsSurface.thinking")}: ${t(`settingsSurface.thinking_${levels[index]}`)}`}
          minValue={0}
          maxValue={levels.length - 1}
          step={1}
          value={index}
          isDisabled={disabled || savingSelection}
          data-saving={savingSelection || undefined}
          data-maximum={index === levels.length - 1 || undefined}
          data-level={levels[index]}
          data-direct-drag={dragging || undefined}
          onPointerDownCapture={(event) => {
            setDragging(
              Boolean(
                (event.target as Element).closest(".model-picker-slider-thumb"),
              ),
            );
          }}
          onPointerMoveCapture={(event) => {
            if (
              event.buttons === 1 &&
              (Math.abs(event.movementX) > 1 || Math.abs(event.movementY) > 1)
            )
              setDragging(true);
          }}
          onPointerUpCapture={() => setDragging(false)}
          onPointerCancelCapture={() => setDragging(false)}
          onChange={(position) =>
            setPreview({
              level: levels[Array.isArray(position) ? position[0]! : position]!,
            })
          }
          onChangeEnd={(position) => {
            setDragging(false);
            const level =
              levels[Array.isArray(position) ? position[0]! : position]!;
            setPreview({ level, submitted: true });
            void onSelect(level).then((saved) => {
              if (!saved) setPreview(null);
            });
          }}
        >
          <Slider.Track className="model-picker-slider-track">
            <Slider.Fill className="model-picker-slider-fill">
              {work &&
                open &&
                index === levels.length - 1 &&
                !disabled &&
                !savingSelection && (
                  <ModelEffortPixels level={levels[index]!} />
                )}
            </Slider.Fill>
            <div className="model-picker-slider-dots" aria-hidden="true">
              {levels.map((level, position) => (
                <span key={level} data-filled={position <= index} />
              ))}
            </div>
            <Slider.Thumb className="model-picker-slider-thumb" />
          </Slider.Track>
        </Slider>
      )}
      {work && hasThinking && (
        <div className="model-picker-effort-range" aria-hidden="true">
          <span>{t("chat.composer.thinkingFaster")}</span>
          <span>{t("chat.composer.thinkingDeeper")}</span>
        </div>
      )}
    </div>
  );
}
