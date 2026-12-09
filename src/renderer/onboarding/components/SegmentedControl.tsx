import { motion } from "motion/react";
import { useTranslation } from "react-i18next";
import type { ConnectAiTab } from "../onboarding-types";
import { useStartupReducedMotion } from "../StartupStage";

export function SegmentedControl({
  activeTab,
  onChange,
  disabled = false,
}: {
  activeTab: ConnectAiTab;
  onChange: (tab: ConnectAiTab) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const reduced = useStartupReducedMotion();
  const isOfficial = activeTab === "official" || activeTab === "authorize";
  const isRelay = activeTab === "relay" || activeTab === "manual";

  return (
    <div
      role="tablist"
      aria-label={t("onboarding.connect.title")}
      className="relative flex p-1 bg-ui-form-subtle rounded-xl mb-6 select-none"
    >
      <motion.button
        type="button"
        role="tab"
        data-testid="segment-authorize"
        aria-selected={isOfficial}
        disabled={disabled}
        whileTap={disabled || reduced ? undefined : { scale: 0.98 }}
        onClick={() => onChange("official")}
        className={`relative flex-1 py-1.5 text-[13px] text-center cursor-pointer rounded-lg transition-colors z-10 ${
          isOfficial
            ? "text-ui-heading font-medium"
            : "text-ui-form-muted hover:text-ui-heading font-normal"
        } ${disabled ? "opacity-50 cursor-not-allowed" : ""} enabled:cursor-pointer disabled:cursor-not-allowed!`}
      >
        {isOfficial && (
          <motion.div
            layoutId={reduced ? undefined : "segmented-tab-pill"}
            className="absolute inset-0 rounded-lg bg-surface shadow-card -z-10"
            transition={{
              type: "spring",
              stiffness: 480,
              damping: 36,
              mass: 0.8,
            }}
          />
        )}
        <span>{t("onboarding.connect.tabs.official")}</span>
      </motion.button>
      <motion.button
        type="button"
        role="tab"
        data-testid="segment-manual"
        aria-selected={isRelay}
        disabled={disabled}
        whileTap={disabled || reduced ? undefined : { scale: 0.98 }}
        onClick={() => onChange("relay")}
        className={`relative flex-1 py-1.5 text-[13px] text-center cursor-pointer rounded-lg transition-colors z-10 ${
          isRelay
            ? "text-ui-heading font-medium"
            : "text-ui-form-muted hover:text-ui-heading font-normal"
        } ${disabled ? "opacity-50 cursor-not-allowed" : ""} enabled:cursor-pointer disabled:cursor-not-allowed!`}
      >
        {isRelay && (
          <motion.div
            layoutId={reduced ? undefined : "segmented-tab-pill"}
            className="absolute inset-0 rounded-lg bg-surface shadow-card -z-10"
            transition={{
              type: "spring",
              stiffness: 480,
              damping: 36,
              mass: 0.8,
            }}
          />
        )}
        <span>{t("onboarding.connect.tabs.relay")}</span>
      </motion.button>
    </div>
  );
}
