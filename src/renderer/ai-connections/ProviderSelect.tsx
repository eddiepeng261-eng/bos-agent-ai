import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Popover } from "@heroui/react";
import { Check, ChevronDown } from "lucide-react";
import { motion } from "motion/react";
import { ProviderBrandIcon } from "../onboarding/components/ProviderBrandIcon";
import { useStartupReducedMotion } from "../onboarding/StartupStage";

/**
 * 服务商条目定义；label/subtitle 由调用方完成本地化。
 */
export interface ProviderSelectItem {
  id: string;
  /** 主展示名 (官方为品牌如 "Claude"，中转为本地化预设名) */
  label: string;
  /** 次展示名 (官方服务商全名如 "Anthropic")，冗余时缺省不展示 */
  subtitle?: string;
  /** 图标键名 */
  icon?: string;
}

/**
 * 统一服务商下拉列表 (官方直连与中转/第三方共用)
 * 特点：
 * 1. HeroUI Popover 驱动：自动处理外点关闭、焦点与 portal
 * 2. 触发器沿用原"更多服务商"样式：图标 + 品牌 (全名) + 已配置徽标
 * 3. 条目沿用原下拉条目样式：图标 + 品牌 + 全名 + 已配置对勾
 * 4. defaultOpen 仅供 SSR 测试内联渲染条目，运行时恒为 false
 */
export function ProviderSelect({
  items,
  selectedId,
  onSelect,
  isItemConfigured,
  disabled = false,
  testIdPrefix,
  defaultOpen = false,
  placeholderKey = "onboarding.connect.official.selectMoreProviders",
}: {
  items: readonly ProviderSelectItem[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  isItemConfigured?: (id: string) => boolean;
  disabled?: boolean;
  testIdPrefix: string;
  defaultOpen?: boolean;
  placeholderKey?: string;
}) {
  const { t } = useTranslation();
  const reduced = useStartupReducedMotion();
  const [open, setOpen] = useState(false);
  const [scrolling, setScrolling] = useState(false);
  const scrollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (scrollTimer.current) clearTimeout(scrollTimer.current);
    },
    [],
  );
  const changeOpen = (nextOpen: boolean) => {
    setOpen(nextOpen);
    setScrolling(false);
    if (scrollTimer.current) clearTimeout(scrollTimer.current);
  };
  const handleScroll = () => {
    setScrolling(true);
    if (scrollTimer.current) clearTimeout(scrollTimer.current);
    scrollTimer.current = setTimeout(() => setScrolling(false), 800);
  };
  const selected = items.find((item) => item.id === selectedId) ?? null;
  const selectedConfigured = selected
    ? (isItemConfigured?.(selected.id) ?? false)
    : false;

  const pick = (id: string) => {
    changeOpen(false);
    onSelect(id);
  };

  const renderItems = () =>
    items.map((item) => {
      const isSelected = item.id === selectedId;
      const isConnected = isItemConfigured?.(item.id) ?? false;
      return (
        <button
          key={item.id}
          type="button"
          data-testid={`${testIdPrefix}-${item.id}`}
          aria-pressed={isSelected}
          disabled={disabled}
          onClick={() => pick(item.id)}
          className={`flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left text-[12px] transition-colors ${
            isSelected
              ? "bg-selected text-ui-link font-medium"
              : "text-ui-heading hover:bg-ui-form-subtle"
          } ${
            disabled
              ? "cursor-not-allowed opacity-60"
              : "cursor-pointer active:translate-y-[0.5px]"
          }`}
        >
          <span className="flex min-w-0 items-center gap-2.5">
            {item.icon && <ProviderBrandIcon provider={item.icon} size={18} />}
            <span className="truncate">{item.label}</span>
            {item.subtitle && (
              <span className="truncate text-[11px] text-ui-form-muted">
                {item.subtitle}
              </span>
            )}
          </span>
          {isConnected && (
            <motion.span
              initial={reduced ? false : { scale: 0 }}
              animate={{ scale: 1 }}
              transition={{ type: "spring", stiffness: 500, damping: 25 }}
              className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-ui-connected dark:bg-status-success-bg text-white dark:text-status-success"
            >
              <Check size={10} className="stroke-[3]" />
            </motion.span>
          )}
        </button>
      );
    });

  const triggerLabel = selected
    ? selected.subtitle
      ? `${selected.label} (${selected.subtitle})`
      : selected.label
    : t(placeholderKey);

  // 开关完全由 Popover 的 onOpenChange 驱动（RAC DialogTrigger 会向触发器注入 onPress: state.toggle）。
  // 触发器上不能自带 onPress：它会被 chain 成第二次 toggle，受控状态下净效果为打开即关闭。
  return (
    <div className="relative w-full">
      <Popover isOpen={open} onOpenChange={changeOpen}>
        <Button
          data-testid={`${testIdPrefix}-select`}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={triggerLabel}
          isDisabled={disabled}
          className={`flex w-full items-center justify-between px-3 py-2 min-h-[38px] rounded-lg border text-left text-[12px] transition-colors ${
            selected
              ? "border-focus bg-selected/40 text-ui-heading"
              : "border-ui-form-border bg-surface hover:bg-ui-form-hover text-ui-form-muted"
          } ${disabled ? "opacity-60" : ""}`}
        >
          <span className="flex min-w-0 items-center gap-2">
            {selected?.icon && (
              <ProviderBrandIcon provider={selected.icon} size={18} />
            )}
            <span className="truncate font-medium text-ui-heading">
              {triggerLabel}
            </span>
            {selectedConfigured && (
              <span className="ml-1 inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-ui-connected">
                <Check size={11} className="stroke-[3]" />
                {t("onboarding.connect.official.connectedBadge")}
              </span>
            )}
          </span>
          <ChevronDown
            size={14}
            className={`shrink-0 text-ui-placeholder transition-transform ${
              open ? "rotate-180" : ""
            }`}
          />
        </Button>
        <Popover.Content
          placement="bottom start"
          offset={6}
          className="provider-select-popover"
        >
          <Popover.Dialog aria-label={t(placeholderKey)}>
            <div
              className="provider-select-menu"
              data-scrolling={scrolling || undefined}
              onScroll={handleScroll}
            >
              {renderItems()}
            </div>
          </Popover.Dialog>
        </Popover.Content>
      </Popover>
      {defaultOpen && (
        <div
          data-testid={`${testIdPrefix}-menu`}
          className="relative z-50 mt-1 rounded-xl border border-ui-form-border bg-surface p-1 shadow-lg"
        >
          {renderItems()}
        </div>
      )}
    </div>
  );
}
